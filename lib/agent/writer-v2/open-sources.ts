/**
 * Free, reusable sources asked directly, never through an aggregator under
 * another name. Each one fails alone: a source that is down is logged and
 * skipped. Check them all for $0: scripts/probe-open-sources.mts
 */
import { keywords } from './keywords';
import { bestWindow } from './research';
import type { WebPage } from './types';

export interface OpenSource {
  id: string;
  what: string;
  licence: string;
  /** Free key to request. Without it the source is skipped. */
  key?: string;
  find: (query: string, http: Http, key: string) => Promise<WebPage[]>;
}

export interface Http {
  get: (url: string) => Promise<any>;
  post: (url: string, body: unknown, type?: 'json' | 'form') => Promise<any>;
}

const enc = encodeURIComponent;
const clean = (s: unknown): string => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const day = (s: unknown): string | undefined => String(s ?? '').match(/^\d{4}(-\d{2}(-\d{2})?)?/)?.[0];
const list = (x: any): any[] => (Array.isArray(x) ? x : x && typeof x === 'object' ? Object.values(x) : []);
/** Official engines require every word: five are enough. */
export const shortQuery = (query: string): string => keywords(query).filter(w => !/^\d+$/.test(w)).slice(0, 5).join(' ');

/** Commercial reuse allowed. NC licences and unknown licences are refused. */
export const reusable = (licence: unknown): boolean => {
  const l = String(licence ?? '').toLowerCase().replace(/[_-]/g, ' ');
  return /\bcc ?0\b|\bcc by\b|public domain|creativecommons\.org\/(licenses\/by\/|publicdomain)/.test(l) && !/\bnc\b|\/by nc/.test(l);
};

export const OPEN_SOURCES: OpenSource[] = [
  {
    id: 'federal-register', what: 'US rules, notices and presidential documents', licence: 'US public domain',
    async find(q, http) {
      const fields = ['title', 'abstract', 'html_url', 'publication_date', 'document_number', 'agencies'].map(f => `fields[]=${f}`).join('&');
      const d = await http.get(`https://www.federalregister.gov/api/v1/documents.json?conditions[term]=${enc(shortQuery(q))}&per_page=6&order=relevance&${fields}`);
      return list(d?.results).map(r => ({ title: clean(r.title), url: r.html_url, text: clean(r.abstract),
        // The site is closed to programs. The same text is published on govinfo.
        readAt: r.document_number && r.publication_date ? `https://www.govinfo.gov/content/pkg/FR-${r.publication_date}/html/${r.document_number}.htm` : undefined,
        date: day(r.publication_date), publisher: r.agencies?.[0]?.name ?? 'Federal Register', type: 'official document' }));
    },
  },
  {
    id: 'govinfo', what: 'US Congress: hearings, reports, bills, laws', licence: 'US public domain', key: 'DATA_GOV_API_KEY',
    async find(q, http, key) {
      const d = await http.post(`https://api.govinfo.gov/search?api_key=${enc(key)}`, { query: shortQuery(q), pageSize: 6, offsetMark: '*', sorts: [{ field: 'score', sortOrder: 'DESC' }] });
      return list(d?.results).filter(r => r.packageId).map(r => ({
        title: clean(r.title), date: day(r.dateIssued), text: '', publisher: clean(r.governmentAuthor?.[0]) || 'US Government Publishing Office', type: 'official document',
        url: `https://www.govinfo.gov/content/pkg/${r.packageId}/html/${r.granuleId ?? r.packageId}.htm`,
      }));
    },
  },
  {
    id: 'eur-lex', what: 'EU law and Commission documents', licence: 'free reuse, Decision 2011/833/EU',
    async find(q, http) {
      // Queries open with the actors: the last words are the common ones.
      const words = shortQuery(q).split(' ').filter(w => /^[a-z]+$/.test(w)).slice(0, 3);
      if (words.length < 2) return [];
      const sparql = `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#> SELECT DISTINCT ?celex ?title ?date WHERE { ?w cdm:resource_legal_id_celex ?celex ; cdm:work_date_document ?date . ?e cdm:expression_belongs_to_work ?w ; cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> ; cdm:expression_title ?title . ?title bif:contains "${words.map(w => `'${w}'`).join(' AND ')}" . } ORDER BY DESC(?date) LIMIT 6`;
      const d = await http.post('https://publications.europa.eu/webapi/rdf/sparql', { query: sparql, format: 'application/sparql-results+json' }, 'form');
      return list(d?.results?.bindings).filter(b => /^[1-9]/.test(b.celex?.value ?? '')).map(b => ({
        title: clean(b.title?.value), date: day(b.date?.value), text: '', publisher: 'European Union, EUR-Lex', type: 'official document',
        url: `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${enc(b.celex.value)}`,
        readAt: `https://publications.europa.eu/resource/celex/${enc(b.celex.value)}`,
      }));
    },
  },
  {
    id: 'world-bank', what: 'World Bank reports and working papers', licence: 'mostly CC BY',
    async find(q, http) {
      const d = await http.get(`https://search.worldbank.org/api/v3/wds?format=json&qterm=${enc(shortQuery(q))}&rows=6&fl=docdt,abstracts,display_title,url,docty`);
      return list(d?.documents).filter(r => r?.display_title).map(r => ({
        title: clean(r.display_title), url: String(r.url ?? '').replace(/^http:/, 'https:'), text: clean(r.abstracts?.['cdata!'] ?? r.abstracts), date: day(r.docdt), publisher: 'World Bank', type: 'official document',
      }));
    },
  },
  {
    // Harvard Dataverse refuses programs (403) and registers its datasets here, under this prefix.
    // Without the prefix the search takes longer than we can wait.
    id: 'datacite', what: 'Research datasets of Harvard Dataverse', licence: 'metadata CC0',
    async find(q, http) {
      const d = await http.get(`https://api.datacite.org/dois?query=${enc(`titles.title:(${shortQuery(q).split(' ').slice(0, 3).join(' AND ')})`)}&prefix=10.7910&resource-type-id=dataset&page[size]=8`);
      return list(d?.data).map(r => r.attributes ?? {}).filter(a => a.doi && a.titles?.[0]?.title).map(a => ({
        title: clean(a.titles[0].title), url: `https://doi.org/${a.doi}`, text: clean(list(a.descriptions).map(x => x.description).join(' ')),
        date: day(a.published ?? a.publicationYear), publisher: clean(a.publisher?.name ?? a.publisher), type: 'research dataset, read as description',
      }));
    },
  },
  {
    id: 'europe-pmc', what: 'Life sciences and public health, open licences only', licence: 'CC BY or CC0, others refused',
    async find(q, http) {
      const d = await http.get(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${enc(`${shortQuery(q)} AND OPEN_ACCESS:y`)}&format=json&resultType=core&pageSize=8`);
      return list(d?.resultList?.result).filter(r => r.doi && reusable(r.license)).map(r => ({
        title: clean(r.title), url: `https://doi.org/${r.doi}`, text: clean(r.abstractText), date: day(r.firstPublicationDate), publisher: r.journalInfo?.journal?.title, type: 'academic paper, read as abstract',
      }));
    },
  },
  {
    id: 'reliefweb', what: 'UN and humanitarian field reports', licence: 'read and cited, never redistributed', key: 'RELIEFWEB_APPNAME',
    async find(q, http, key) {
      const fields = ['title', 'body', 'url_alias', 'date.original', 'source.name'].map(f => `fields[include][]=${f}`).join('&');
      const d = await http.get(`https://api.reliefweb.int/v2/reports?appname=${enc(key)}&query[value]=${enc(shortQuery(q))}&query[operator]=AND&limit=6&${fields}`);
      return list(d?.data).map(r => r.fields ?? {}).filter(f => f.title).map(f => ({
        title: clean(f.title), url: f.url_alias, text: clean(f.body), date: day(f.date?.original), publisher: f.source?.[0]?.name ?? 'ReliefWeb', type: 'field report',
      }));
    },
  },
];

const MIN_TEXT = 600;
/** Share of the query's words a document must carry to be worth reading. */
const MIN_MATCH = 0.5;
/** Stricter once the text is open: a title alone can be too short to judge. */
const MIN_MATCH_READ = 0.75;

export function matchScore(query: string, page: WebPage): number {
  const words = keywords(query).filter(w => !/^\d+$/.test(w));
  const text = `${page.title} ${page.text}`.toLowerCase();
  return words.length ? words.filter(w => text.includes(w)).length / words.length : 0;
}

export async function searchOpenSources(
  query: string,
  deps: { http: Http; read: (url: string) => Promise<string>; env: Record<string, string | undefined>; isRetracted: (doi: string) => Promise<boolean>; log: (l: string) => void; failures?: Map<string, number> },
  limit = 2,
  sources = OPEN_SOURCES,
): Promise<WebPage[]> {
  if (!shortQuery(query)) return [];
  const found = await Promise.all(sources.map(async s => {
    const key = s.key ? deps.env[s.key] ?? '' : '';
    // Two failures in a row: left alone for the rest of the run.
    const failed = deps.failures?.get(s.id) ?? 0;
    if ((s.key && !key) || failed >= 2) return [];
    try {
      const pages = (await s.find(query, deps.http, key)).filter(p => /^https?:\/\//.test(p.url ?? ''));
      deps.failures?.delete(s.id);
      return pages.map(p => ({ p, from: s.id }));
    } catch (e) {
      deps.failures?.set(s.id, failed + 1);
      // Never log the address: it can carry a key.
      deps.log(`[writer-v2] open source ${s.id}: unavailable (${((e as Error).message ?? '').split(/https?:/)[0].slice(0, 80)})`);
      return [];
    }
  }));
  const ranked = found.flat().map(({ p, from }) => ({ p, from, score: matchScore(query, p), title: matchScore(query, { ...p, text: '' }) })).filter(x => x.score >= MIN_MATCH)
    .sort((a, b) => (b.score + b.title / 2) - (a.score + a.title / 2) || (b.p.date ?? '').localeCompare(a.p.date ?? ''));
  const out: WebPage[] = [];
  // One document per source: two texts of the same archive rarely say two things.
  const used = new Set<string>();
  let tried = 0;
  for (const { p, from } of ranked) {
    if (out.length >= limit || tried >= limit * 3) break;
    if (used.has(from)) continue;
    tried++;
    const doi = p.url.match(/^https:\/\/doi\.org\/(.+)$/)?.[1];
    if (doi && await deps.isRetracted(doi)) continue;
    const opened = p.text.length >= MIN_TEXT || doi ? '' : await deps.read(p.readAt ?? p.url);
    const text = opened || p.text;
    if (text.length < MIN_TEXT) continue;
    // An opened page answers for itself, without its title. One passage must carry the words together: a long law contains them all somewhere.
    const passage = bestWindow(text, keywords(query), 3000).text;
    if (matchScore(query, { ...p, title: opened ? '' : p.title, text: passage }) >= MIN_MATCH_READ) { out.push({ ...p, text }); used.add(from); }
  }
  return out;
}
