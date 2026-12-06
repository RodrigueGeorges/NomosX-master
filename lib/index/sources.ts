/**
 * Source-specific mappers for the NomosX index — all pure (tested offline).
 * Response shapes not verifiable from CI are mapped defensively (several
 * candidate keys) and every ingester has a --probe / --dry-run mode.
 */

import { createHash } from 'node:crypto';
import type { HarvestedDoc } from './harvest';

const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const yearOf = (d: unknown) => { const m = /(1[89]|20)\d{2}/.exec(String(d ?? '')); return m ? Number(m[0]) : null; };
const first = (o: any, ...keys: string[]) => { for (const k of keys) { const v = k.split('.').reduce((a, p) => a?.[p], o); if (v != null && v !== '') return v; } return null; };
const asArray = (v: any) => (Array.isArray(v) ? v : v == null ? [] : [v]);

// ─── theses.fr (ABES, Licence Ouverte) ────────────────────────────────────

/** theses.fr search API hit → doc. Abstract: French first, English fallback. */
export function mapThesesFr(t: any): HarvestedDoc | null {
  const id = clean(first(t, 'id', 'nnt', 'numSujet'));
  const title = clean(first(t, 'titrePrincipal', 'titre', 'titres.fr', 'titres.en', 'title'));
  if (!id || !title) return null;
  const resumes = first(t, 'resumes') ?? {};
  const abstract = clean(first(t, 'resume', 'resumes.fr', 'resumes.en') ?? (typeof resumes === 'object' ? Object.values(resumes)[0] : ''));
  const date = clean(first(t, 'dateSoutenance', 'datePremiereInscriptionDoctorat', 'date'));
  const isoDate = date.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1');
  const doi = clean(t?.doi).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').toLowerCase();
  const authors = asArray(first(t, 'auteurs', 'auteur')).map((a: any) => clean(typeof a === 'string' ? a : `${a?.prenom ?? ''} ${a?.nom ?? ''}`)).filter(Boolean);
  const etab = first(t, 'etabSoutenanceN', 'etabSoutenance.nom', 'etablissementSoutenance.nom');
  const discipline = clean(first(t, 'discipline'));
  const status = clean(first(t, 'status')).toLowerCase();
  return {
    id: `theses-fr:${id}`,
    provider: 'theses-fr',
    type: 'thesis',
    title: title.slice(0, 1000),
    abstract: abstract ? abstract.slice(0, 8000) : null,
    year: yearOf(date),
    doi: /^10\.\d{4,9}\/\S+$/.test(doi) ? doi : null,
    url: `https://theses.fr/${id}`,
    pdfUrl: null,
    authors,
    publishedDate: /^\d{4}-\d{2}-\d{2}/.test(isoDate) ? isoDate.slice(0, 10) : null,
    language: clean(first(t, 'langues.0', 'langue')) || 'fr',
    issuer: etab ? clean(etab) : null,
    topics: [discipline, ...asArray(first(t, 'sujetsRameau', 'sujets', 'motsCles')).map((s: any) => clean(typeof s === 'string' ? s : s?.libelle))]
      .filter(Boolean).slice(0, 12)
      .concat(status === 'encours' || status === 'en cours' ? ['thesis-in-progress'] : []),
  };
}

// ─── OpenAIRE projects (CC BY) ────────────────────────────────────────────

/** OpenAIRE Graph project record → doc. Grants are foresight signals: what is being funded, by whom, until when. */
export function mapOpenAireProject(p: any): HarvestedDoc | null {
  const id = clean(p?.id);
  const title = clean(p?.title);
  if (!id || !title) return null;
  const f = asArray(p?.fundings)[0] ?? {};
  const funder = clean(f.shortName || f.name);
  const amount = p?.granted?.fundedAmount ?? p?.granted?.totalCost;
  const money = amount ? ` Funding: ${Math.round(Number(amount)).toLocaleString('en-US')} ${p?.granted?.currency ?? ''}.` : '';
  const span = p?.startDate || p?.endDate ? ` Period: ${p?.startDate ?? '?'} → ${p?.endDate ?? '?'}.` : '';
  const header = `${funder ? `[${funder}${f.fundingStream?.description ? ` · ${clean(f.fundingStream.description)}` : ''}] ` : ''}${p?.acronym ? `${clean(p.acronym)} — ` : ''}`;
  return {
    id: `openaire-project:${id}`,
    provider: 'openaire-projects',
    type: 'project',
    title: `${header}${title}`.slice(0, 1000),
    abstract: `${clean(p?.summary)}${money}${span}`.trim().slice(0, 8000) || null,
    year: yearOf(p?.startDate),
    doi: null,
    url: clean(p?.websiteUrl) || null,
    pdfUrl: null,
    authors: [],
    publishedDate: p?.startDate ?? null,
    language: 'en',
    issuer: funder || null,
    topics: asArray(p?.keywords ? String(p.keywords).split(/[;,]/) : p?.subjects).map(clean).filter(Boolean).slice(0, 12),
  };
}

// ─── RePEc / ReDIF (open metadata) ────────────────────────────────────────

/** Parse a ReDIF file (one or many templates) into field maps. Continuation lines are joined. */
const REDIF_KEYS = new Set(['title', 'abstract', 'handle', 'keywords', 'year', 'month', 'volume', 'issue', 'pages', 'number', 'length', 'note', 'doi', 'name', 'url', 'type', 'series', 'journal', 'publisher', 'edition', 'chapter', 'availability', 'price', 'isbn', 'issn', 'homepage']);

/** Parse a ReDIF file (one or many templates) into field maps. A line is a new field only if its key is a ReDIF key; anything else continues the previous value. */
export function parseReDIF(text: string): Array<Record<string, string[]>> {
  const out: Array<Record<string, string[]>> = [];
  let cur: Record<string, string[]> | null = null;
  let lastKey: string | null = null;
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const m = /^([A-Za-z][A-Za-z0-9-]*):\s?(.*)$/.exec(raw);
    const key = m?.[1].toLowerCase();
    if (m && key && (key.includes('-') || REDIF_KEYS.has(key))) {
      if (key === 'template-type') { cur = {}; out.push(cur); }
      if (!cur) continue;
      (cur[key] ??= []).push(m[2].trim());
      lastKey = key;
    } else if (cur && lastKey && raw.trim()) {
      const arr = cur[lastKey]; arr[arr.length - 1] = `${arr[arr.length - 1]} ${raw.trim()}`.trim();
    }
  }
  return out;
}

export function redifToDoc(t: Record<string, string[]>, issuer: string | null): HarvestedDoc | null {
  const type = (t['template-type']?.[0] ?? '').toLowerCase();
  if (!/redif-(paper|article|chapter|book)/.test(type)) return null;
  const handle = t['handle']?.[0]; const title = t['title']?.[0];
  if (!handle || !title) return null;
  const files = t['file-url'] ?? [];
  const date = t['creation-date']?.[0] ?? t['year']?.[0] ?? null;
  const doi = (t['doi']?.[0] ?? '').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').toLowerCase() || null;
  return {
    id: `repec:${handle.replace(/^repec:/i, '')}`.slice(0, 250),
    provider: 'repec',
    type: type.includes('paper') ? 'report' : 'paper',
    title: clean(title).slice(0, 1000),
    abstract: clean(t['abstract']?.join(' ')).slice(0, 8000) || null,
    year: yearOf(date),
    doi,
    url: files.find(f => !/\.pdf($|\?)/i.test(f)) ?? files[0] ?? null,
    pdfUrl: files.find(f => /\.pdf($|\?)/i.test(f)) ?? null,
    authors: (t['author-name'] ?? []).slice(0, 30),
    publishedDate: date && /^\d{4}-\d{2}(-\d{2})?$/.test(date) ? date : null,
    language: null,
    issuer,
    topics: [...(t['classification-jel']?.[0]?.split(/[,\s]+/) ?? []).filter(Boolean).map(j => `JEL:${j}`), ...(t['keywords']?.[0]?.split(/[;,]/).map(clean) ?? [])].filter(Boolean).slice(0, 12),
  };
}

/** Archive template (URL of the archive's ReDIF directory). */
export function archiveUrl(t: Record<string, string[]>): { handle: string; url: string; name: string } | null {
  if (!/redif-archive/i.test(t['template-type']?.[0] ?? '')) return null;
  const handle = t['handle']?.[0]; const url = t['url']?.[0];
  return handle && url ? { handle, url: url.endsWith('/') ? url : `${url}/`, name: t['name']?.[0] ?? handle } : null;
}

/** Links from an HTTP directory index (Apache/nginx style). */
export function dirListing(html: string, base: string): { dirs: string[]; rdfs: string[] } {
  const hrefs = [...html.matchAll(/href="([^"?#]+)"/gi)].map(m => m[1]).filter(h => !h.startsWith('/') && !h.startsWith('..') && !/^[a-z]+:/i.test(h));
  return {
    dirs: hrefs.filter(h => h.endsWith('/')).map(h => new URL(h, base).toString()),
    rdfs: hrefs.filter(h => /\.(rdf|redif)$/i.test(h)).map(h => new URL(h, base).toString()),
  };
}

// ─── ParlaMint (CC BY) ────────────────────────────────────────────────────

/** Parse a ParlaMint *-meta.tsv into rows keyed by header. */
export function parseTsv(text: string): Array<Record<string, string>> {
  const [head, ...lines] = text.replace(/\r/g, '').split('\n').filter(Boolean);
  const cols = (head ?? '').split('\t');
  return lines.map(l => { const f = l.split('\t'); return Object.fromEntries(cols.map((c, i) => [c, f[i] ?? ''])); });
}

/**
 * Join a ParlaMint day file (.txt: "<speechId>\t<text>") with its meta rows.
 * Keeps substantive speeches (≥ minWords, not chair) — the actor-position
 * signal for actor maps. Party + coalition/opposition status go in topics.
 */
export function parlamintSpeeches(txt: string, meta: Array<Record<string, string>>, country: string, minWords = 400): HarvestedDoc[] {
  const byId = new Map(meta.map(r => [r['ID'], r]));
  const out: HarvestedDoc[] = [];
  for (const line of txt.replace(/\r/g, '').split('\n')) {
    const tab = line.indexOf('\t'); if (tab < 0) continue;
    const sid = line.slice(0, tab); const text = line.slice(tab + 1).trim();
    const m = byId.get(sid); if (!m) continue;
    if (/chair/i.test(m['Speaker_role'] ?? '')) continue;
    if (text.split(/\s+/).length < minWords) continue;
    const party = clean(m['Speaker_party_name'] || m['Speaker_party']);
    const who = clean(m['Speaker_name']);
    const minister = /minister/i.test(m['Speaker_minister'] ?? '') || m['Speaker_minister'] === 'Minister';
    out.push({
      id: `parlamint:${sid}`.slice(0, 250),
      provider: 'parlamint',
      type: 'speech',
      title: `${who}${party ? ` (${party})` : ''}${minister ? ' — Minister' : ''} — ${clean(m['Title'] || m['Body'] || `Parliament ${country}`)}`.slice(0, 1000),
      abstract: text.slice(0, 8000),
      year: yearOf(m['Date']),
      doi: null,
      url: null,
      pdfUrl: null,
      authors: who ? [who] : [],
      publishedDate: m['Date'] || null,
      language: m['Lang'] || null,
      issuer: `Parliament ${country}`,
      topics: [`country:${country}`, party && `party:${party}`, m['Party_status'] && `status:${m['Party_status']}`, m['Party_orientation'] && `orientation:${m['Party_orientation']}`, m['Topic'] && `topic:${m['Topic']}`]
        .filter(Boolean) as string[],
    });
  }
  return out;
}

export const stableId = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 16);
