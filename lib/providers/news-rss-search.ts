/**
 * NomosX keyless news search — Bing News RSS.
 *
 * bing.com/news/search?q=…&format=RSS is a free public endpoint (no key, no
 * credit quota). Measured from the prod container 2026-11-29: HTTP 200 in
 * ~220ms, 10-12 fresh on-topic articles per keyword query.
 *
 * Google News RSS was measured at the same time and returns HTTP 503 to the
 * prod datacenter IP on every query — deliberately not implemented.
 */

import { fetchFromProvider } from '../http-client';

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'by', 'with', 'at', 'from', 'as', 'into', 'than',
  'is', 'are', 'was', 'were', 'be', 'been', 'will', 'would', 'can', 'could', 'should', 'do', 'does', 'did', 'has', 'have',
  'how', 'what', 'which', 'who', 'when', 'where', 'why', 'whether', 'that', 'this', 'these', 'those', 'their', 'its', 'it',
  'current', 'between', 'before', 'after', 'during', 'least', 'most', 'more', 'any', 'new', 'explicitly', 'officially',
  // Forecast-question scaffolding — verbs and quantifiers no headline carries
  'hold', 'holds', 'implement', 'implements', 'interact', 'interacts', 'shape', 'shapes', 'create', 'creates', 'address',
  'addresses', 'report', 'reports', 'show', 'shows', 'release', 'released', 'announce', 'announces', 'become', 'becomes',
  'reach', 'reaches', 'exceed', 'exceeds', 'remain', 'remains', 'maintain', 'maintains', 'one', 'two', 'three', 'least',
]);

/**
 * News engines AND every term: a natural-language scout query returns zero
 * hits (measured: 0 items on a 17-word question, 10 on its 4 keywords).
 * Keep the first `max` content words, in order, dropping dates and stopwords.
 */
export function condenseNewsQuery(query: string, max = 6): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of query.replace(/[^\p{L}\p{N}\s'-]/gu, ' ').split(/\s+/)) {
    const w = raw.replace(/^['-]+|['-]+$/g, '');
    const key = w.toLowerCase();
    if (!w || STOPWORDS.has(key) || seen.has(key)) continue;
    if (/^\d[\d\/-]*$/.test(w) || (w.length < 3 && w !== w.toUpperCase())) continue;
    seen.add(key);
    out.push(w);
    if (out.length >= max) break;
  }
  return out.join(' ');
}

/**
 * Entity-only fallback for news search: proper nouns (capitalized tokens that
 * are not the first word) plus numbers/years — "Will official final turnout
 * figures for Spain's November 23, 2026 election exceed…" → "Spain November
 * 23 2026". Long adjective-dense queries return 0 news hits where the bare
 * entity set returns pages (canary-10: Spain election corpus missed every
 * news provider on the full formulation).
 */
export function entityNewsQuery(query: string, max = 4): string {
  const words = query.replace(/[^\p{L}\p{N}\s'-]/gu, ' ').split(/\s+/).filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i].replace(/^['-]+|['-]+$/g, '');
    const key = w.toLowerCase();
    if (!w || STOPWORDS.has(key) || seen.has(key)) continue;
    const isProper = i > 0 && /^\p{Lu}/u.test(w);
    const isNumber = /\d/.test(w);
    if (!isProper && !isNumber) continue;
    seen.add(key);
    out.push(w);
    if (out.length >= max) break;
  }
  return out.join(' ');
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function cleanText(text: string): string {
  return decodeEntities(text.replace(/<!\[CDATA\[|\]\]>/g, '')).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * news.google.com/rss/search returns HTTP 503 to the prod datacenter IP on
 * every query (measured 2026-11-29). ~40 institutional feeds (think-tanks,
 * global-orgs, global-science, global-intelligence, feed-engine) hardcode GN
 * search URLs — translate them to the equivalent Bing News search at fetch
 * time. Bing News handles the site: operator and is keyless (~200ms).
 */
export function googleNewsUrlToBing(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname !== 'news.google.com' || !u.pathname.startsWith('/rss/search')) return url;
    const q = u.searchParams.get('q');
    if (!q) return url;
    return `https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=RSS&setmkt=en-US&setlang=en`;
  } catch {
    return url;
  }
}

/** True when an RSS item link is a Bing apiclick redirect (GN-translated feed). */
export function isBingFeedLink(link: string): boolean {
  return /bing\.com\/news\//i.test(link);
}

/** Bing wraps every result in apiclick.aspx?…&url=<publisher URL> — unwrap it. */
export function unwrapBingLink(link: string): string {
  const decoded = decodeEntities(link.trim());
  try {
    const target = new URL(decoded).searchParams.get('url');
    if (target && /^https?:\/\//i.test(target)) return target;
  } catch { /* not a URL — fall through */ }
  return decoded;
}

const tag = (item: string, name: string): string =>
  item.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'))?.[1]?.trim() ?? '';

async function fetchBingNews(q: string, limit: number): Promise<any[]> {
  const url = `https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=RSS&setmkt=en-US&setlang=en`;
  const xml: string = await fetchFromProvider('bing-news', url, {
    timeout: 10000,
    retries: 0,
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; NomosX Research Bot/1.0)',
      'Accept': 'application/rss+xml, application/xml, text/xml',
    },
    responseType: 'text',
  });
  if (!xml) return [];

  const results: any[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const item = m[1];
    const title = cleanText(tag(item, 'title'));
    const link = unwrapBingLink(tag(item, 'link'));
    if (!title || !/^https?:\/\//i.test(link)) continue;
    const pubDate = tag(item, 'pubDate');
    const parsed = pubDate ? new Date(pubDate) : null;
    const valid = parsed && !isNaN(parsed.getTime());
    const source = cleanText(tag(item, 'News:Source')) || new URL(link).hostname.replace(/^www\./, '');
    results.push({
      id: `bing-news:${link.replace(/^https?:\/\//, '').replace(/[^a-z0-9]/gi, '-').slice(0, 80).toLowerCase()}`,
      provider: 'bing-news',
      type: 'news-article',
      title: title.slice(0, 500),
      abstract: cleanText(tag(item, 'description')).slice(0, 2000) || null,
      url: link,
      pdfUrl: '',
      year: valid ? parsed!.getFullYear() : new Date().getFullYear(),
      authors: [{ name: source }],
      institutions: [source],
      citationCount: null,
      qualityScore: 40,
      oaStatus: 'open',
      documentType: 'article',
      publishedDate: valid ? parsed!.toISOString() : null,
      doi: null,
      topics: ['news'],
      raw: { source, via: 'bing-news', query: q },
    });
  }
  // msn.com syndication pages are JS shells — the reader extracts nothing
  // (measured: 5 chars direct, ~600 via Jina). Original publishers first.
  const shell = (r: any) => (('.' + new URL(r.url).hostname).endsWith('.msn.com') ? 1 : 0);
  return results.sort((x, y) => shell(x) - shell(y)).slice(0, limit);
}

/**
 * Recall collapses with every extra ANDed term (measured: 6 words → 0 items,
 * 5 → 2, 4 → 9 on the same question), so relax from 5 content words down to
 * 3 until the engine returns a usable page. Requests are ~200ms and unmetered.
 */
export async function searchBingNews(query: string, limit = 25): Promise<any[]> {
  try {
    let best: any[] = [];
    const tried = new Set<string>();
    // Relaxation ladder: condensed 5→4→entity-set→3→2. The entity step is the
    // money shot for event questions — "Spain November 2026" beats
    // "official final turnout figures" every time.
    const candidates = [
      condenseNewsQuery(query, 5),
      condenseNewsQuery(query, 4),
      entityNewsQuery(query),
      condenseNewsQuery(query, 3),
      condenseNewsQuery(query, 2),
    ];
    for (const q of candidates) {
      if (q.length < 4 || tried.has(q)) continue;
      tried.add(q);
      const results = await fetchBingNews(q, limit);
      if (results.length > best.length) best = results;
      if (best.length >= 5) break;
    }
    if (best.length > 0) console.log(`[SCOUT/BingNews] Found ${best.length} articles for "${best[0].raw.query}"`);
    return best;
  } catch (err: any) {
    console.warn(`[SCOUT/BingNews] Error: ${err.message?.slice(0, 100)}`);
    return [];
  }
}
