/**
 * Own-pool harvesting primitives — pure parsers + polite fetch loops.
 *
 * Two generic harvesters cover most of the open world without a bespoke
 * client per source:
 *
 *  - OAI-PMH (Dublin Core): the protocol every repository speaks — HAL,
 *    arXiv, PMC, theses.fr, FRASER, Zenodo, EconStor, university and central
 *    bank repositories. One harvester + an endpoint list = thousands of
 *    archives, incremental via `from=`.
 *
 *  - Institutional sitemaps: think tanks, IGOs, central banks and ministries
 *    publish sitemaps. We keep publication-like URLs and read the page's
 *    scholarly meta tags (citation_*, DC.*, og:*) — the same tags Google
 *    Scholar indexes. This is how an Overton-class grey-literature index is
 *    built from public pages. robots.txt is honoured, requests are spaced,
 *    and only metadata + the publisher's own description are stored; full
 *    text is read on demand by the reader, never redistributed.
 */

import * as cheerio from 'cheerio';
import { createHash } from 'node:crypto';

export interface HarvestedDoc {
  id: string;
  provider: string;
  type: string;
  title: string;
  abstract: string | null;
  year: number | null;
  doi: string | null;
  url: string | null;
  pdfUrl: string | null;
  authors: string[];
  publishedDate: string | null;
  language: string | null;
  issuer: string | null;
  topics: string[];
}

const DOI_RE = /10\.\d{4,9}\/[^\s"<>]+/i;
const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const yearOf = (d: string | null) => { const m = d ? /(1[89]|20)\d{2}/.exec(d) : null; return m ? Number(m[0]) : null; };

// ─── OAI-PMH ─────────────────────────────────────────────────────────────

export function parseOaiPage(xml: string, provider: string): { docs: HarvestedDoc[]; resumptionToken: string | null; error: string | null } {
  const $ = cheerio.load(xml, { xmlMode: true });
  const err = $('error').first();
  if (err.length) {
    // noRecordsMatch is a normal empty incremental window, not a failure.
    const code = err.attr('code') ?? 'error';
    return { docs: [], resumptionToken: null, error: code === 'noRecordsMatch' ? null : `${code}: ${clean(err.text())}` };
  }
  const docs: HarvestedDoc[] = [];
  $('record').each((_, rec) => {
    const r = $(rec);
    if (r.find('header').attr('status') === 'deleted') return;
    const ident = clean(r.find('header > identifier').first().text());
    const md = r.find('metadata').first();
    const dc = (tag: string) => md.find(`dc\\:${tag}, ${tag}`).map((__, e) => clean($(e).text())).get().filter(Boolean);
    const title = dc('title')[0];
    if (!ident || !title) return;
    const identifiers = dc('identifier');
    const urls = identifiers.filter(i => /^https?:\/\//.test(i));
    const doiHit = identifiers.concat(dc('relation')).map(i => DOI_RE.exec(i)?.[0]).find(Boolean) ?? null;
    const date = dc('date')[0] ?? null;
    const types = dc('type').map(t => t.toLowerCase());
    docs.push({
      id: `oai:${provider}:${ident.replace(/^oai:/, '')}`.slice(0, 250),
      provider,
      type: types.some(t => /thesis|doctoral/.test(t)) ? 'thesis' : types.some(t => /report|working ?paper|preprint/.test(t)) ? 'report' : 'paper',
      title: title.slice(0, 1000),
      abstract: dc('description').join(' ').slice(0, 8000) || null,
      year: yearOf(date),
      doi: doiHit ? doiHit.replace(/[.,;)]+$/, '').toLowerCase() : null,
      url: urls.find(u => !/\.pdf($|\?)/i.test(u)) ?? urls[0] ?? null,
      pdfUrl: urls.find(u => /\.pdf($|\?)/i.test(u)) ?? null,
      authors: dc('creator').slice(0, 30),
      publishedDate: date,
      language: dc('language')[0] ?? null,
      issuer: dc('publisher')[0] ?? null,
      topics: dc('subject').slice(0, 12),
    });
  });
  const token = clean($('resumptionToken').first().text()) || null;
  return { docs, resumptionToken: token, error: null };
}

export function oaiUrl(base: string, opts: { from?: string; set?: string; token?: string | null; prefix?: string }): string {
  const u = new URL(base);
  u.searchParams.set('verb', 'ListRecords');
  if (opts.token) { u.searchParams.set('resumptionToken', opts.token); return u.toString(); }
  u.searchParams.set('metadataPrefix', opts.prefix ?? 'oai_dc');
  if (opts.from) u.searchParams.set('from', opts.from);
  if (opts.set) u.searchParams.set('set', opts.set);
  return u.toString();
}

// ─── Sitemaps + page meta ────────────────────────────────────────────────

export function parseSitemap(xml: string): { pages: Array<{ loc: string; lastmod: string | null }>; children: string[] } {
  const $ = cheerio.load(xml, { xmlMode: true });
  const children = $('sitemapindex > sitemap > loc').map((_, e) => clean($(e).text())).get();
  const pages = $('urlset > url').map((_, e) => ({ loc: clean($(e).find('loc').text()), lastmod: clean($(e).find('lastmod').text()) || null })).get();
  return { pages: pages.filter(p => p.loc), children };
}

/** Publication-like URL heuristic — keeps reports/papers, drops events, people, tags, pagination. */
export function isPublicationUrl(u: string): boolean {
  const p = u.toLowerCase();
  if (/\.(jpg|jpeg|png|gif|svg|mp3|mp4|zip)(\?|$)/.test(p)) return false;
  if (/\/(tag|tags|category|author|people|staff|experts?|events?|jobs|careers|contact|about|page\/\d+)(\/|$)/.test(p)) return false;
  return /\.pdf(\?|$)/.test(p) || /\/(publications?|research|reports?|papers?|working-papers?|wp|briefs?|policy-briefs?|articles?|analysis|analyses|studies|study|commentar(y|ies)|insights?|notes?|documents?|occasional-papers?|discussion-papers?|en\/pub|speeches?)\//.test(p);
}

/**
 * robots.txt — RFC 9309 matching for `*` and our UA groups. Patterns support
 * `*` (any sequence) and a trailing `$` (end of path). Longest match wins;
 * no match means allowed. A pattern is NOT a plain prefix: stripping at the
 * first wildcard collapsed the bruegel.org `star-slash-star` media rule to `/`,
 * which matched — and blocked — the whole site (fixture-tested).
 */
function robotsPatternToRegex(pattern: string): RegExp {
  const end = pattern.endsWith('$');
  const body = end ? pattern.slice(0, -1) : pattern;
  const specials = new Set(['.', '+', '?', '^', '$', '{', '}', '(', ')', '|', '[', ']', '\\']);
  const escapePart = (part: string) => [...part].map(c => (specials.has(c) ? '\\' + c : c)).join('');
  const escaped = body.split('*').map(escapePart).join('[\\s\\S]*');
  return new RegExp('^' + escaped + (end ? '$' : ''));
}

export function robotsAllows(robotsTxt: string, path: string, ua = 'nomosx'): boolean {
  let applies = false;
  const rules: Array<{ allow: boolean; pattern: string; regex: RegExp }> = [];
  for (const raw of robotsTxt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const [, k, v] = m;
    const key = k.toLowerCase();
    if (key === 'user-agent') applies = v === '*' || v.toLowerCase().includes(ua);
    else if (applies && (key === 'disallow' || key === 'allow') && v) {
      try { rules.push({ allow: key === 'allow', pattern: v, regex: robotsPatternToRegex(v) }); } catch { /* malformed pattern ignored */ }
    }
  }
  const hits = rules.filter(r => r.regex.test(path)).sort((a, b) => b.pattern.length - a.pattern.length);
  return hits.length ? hits[0].allow : true;
}

/** Scholarly/OG meta extraction from a publication landing page. */
export function extractPageMeta(html: string, pageUrl: string, provider: string, issuer: string | null): HarvestedDoc | null {
  const $ = cheerio.load(html);
  const meta = (...names: string[]) => {
    for (const n of names) {
      const v = $(`meta[name="${n}"], meta[property="${n}"]`).first().attr('content');
      if (v && clean(v)) return clean(v);
    }
    return null;
  };
  const metas = (n: string) => $(`meta[name="${n}"]`).map((_, e) => clean($(e).attr('content'))).get().filter(Boolean);
  const title = meta('citation_title', 'DC.title', 'dc.title', 'og:title', 'twitter:title') ?? clean($('h1').first().text()) ?? clean($('title').text());
  if (!title || title.length < 8) return null;
  const date = meta('citation_publication_date', 'citation_date', 'DC.date', 'dc.date', 'article:published_time', 'datePublished');
  const doi = meta('citation_doi', 'DC.identifier', 'dc.identifier');
  const abstract = meta('citation_abstract', 'DC.description', 'dc.description', 'description', 'og:description');
  const pdf = meta('citation_pdf_url');
  const canonical = $('link[rel="canonical"]').attr('href') || pageUrl;
  return {
    id: `web:${provider}:${createHash('sha1').update(canonical).digest('hex').slice(0, 16)}`,
    provider,
    type: /working|discussion|occasional/i.test(pageUrl + title) ? 'report' : 'report',
    title: title.slice(0, 1000),
    abstract: abstract ? abstract.slice(0, 8000) : null,
    year: yearOf(date),
    doi: doi && DOI_RE.test(doi) ? DOI_RE.exec(doi)![0].toLowerCase() : null,
    url: canonical,
    pdfUrl: pdf ?? (/\.pdf(\?|$)/i.test(pageUrl) ? pageUrl : null),
    authors: metas('citation_author').concat(metas('DC.creator'), metas('author')).slice(0, 30),
    publishedDate: date,
    language: $('html').attr('lang')?.slice(0, 5) ?? meta('citation_language', 'DC.language'),
    issuer: meta('citation_publisher', 'DC.publisher', 'og:site_name') ?? issuer,
    topics: metas('citation_keywords').concat(metas('keywords')).flatMap(k => k.split(/[;,]/)).map(clean).filter(Boolean).slice(0, 12),
  };
}

/** Domain list from the existing feed registry (direct feeds + Google News `site:` feeds). */
export function feedDomains(feeds: Array<{ url: string; provider: string; issuer: string; type: string }>): Array<{ domain: string; provider: string; issuer: string }> {
  const out = new Map<string, { domain: string; provider: string; issuer: string }>();
  for (const f of feeds) {
    if (f.type === 'news') continue; // press is not grey literature
    const site = /[?&]q=site:([^+&]+)/.exec(f.url)?.[1];
    let host: string | null = site ? decodeURIComponent(site) : null;
    if (!host) { try { host = new URL(f.url).hostname; } catch { host = null; } }
    if (!host || host.includes('news.google.')) continue;
    const domain = host.replace(/^www\./, '');
    if (!out.has(domain)) out.set(domain, { domain, provider: f.provider, issuer: f.issuer });
  }
  return [...out.values()];
}

/** Map a harvested doc to Source upsert data (shared by both harvesters). */
export function toSourceData(d: HarvestedDoc, ingest: string) {
  return {
    provider: d.provider,
    type: d.type,
    title: d.title,
    abstract: d.abstract,
    year: d.year,
    doi: d.doi,
    url: d.url,
    pdfUrl: d.pdfUrl,
    topics: d.topics,
    jelCodes: [] as string[],
    documentType: d.type,
    issuer: d.issuer,
    publishedDate: d.publishedDate && !Number.isNaN(Date.parse(d.publishedDate)) ? new Date(d.publishedDate) : null,
    language: d.language,
    raw: { authors: d.authors.map(name => ({ name })), ingest } as Record<string, unknown>,
    lastSyncedAt: new Date(),
  };
}
