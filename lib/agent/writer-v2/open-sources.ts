/**
 * Free, reusable sources asked directly, never through an aggregator under
 * another name. Each one fails alone: a source that is down is logged and
 * skipped. Check them all for $0: scripts/probe-open-sources.mts
 */
import { keywords } from './keywords';
import { invertedIndexToText } from '../../text';
import { FEEDS, readFeed } from './feeds';
import { bestWindow } from './research';
import { parseCsv } from './retractions';
import type { WebPage } from './types';

/** One document of each kind per query: four angles rather than four copies. */
export const KINDS = ['official', 'analysis', 'research', 'press'] as const;

export interface OpenSource {
  id: string;
  kind: (typeof KINDS)[number];
  what: string;
  licence: string;
  /** Free key to request. Without it the source is skipped. */
  key?: string;
  find: (query: string, http: Http, key: string) => Promise<WebPage[]>;
}

export interface Http {
  text: (url: string) => Promise<string>;
  get: (url: string, timeoutMs?: number) => Promise<any>;
  post: (url: string, body: unknown, type?: 'json' | 'form') => Promise<any>;
}

const enc = encodeURIComponent;
const clean = (s: unknown): string => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const day = (s: unknown): string | undefined => String(s ?? '').match(/^\d{4}(-\d{2}(-\d{2})?)?/)?.[0];
const list = (x: any): any[] => (Array.isArray(x) ? x : x && typeof x === 'object' ? Object.values(x) : []);
const yearsAgo = (n: number): string => new Date(Date.now() - n * 365 * 86_400_000).toISOString().slice(0, 10);
/** Official engines require every word: five are enough. */
export const shortQuery = (query: string): string => keywords(query).filter(w => !/^\d+$/.test(w)).slice(0, 5).join(' ');

/** Commercial reuse allowed. NC licences and unknown licences are refused. */
export const reusable = (licence: unknown): boolean => {
  const l = String(licence ?? '').toLowerCase().replace(/[_-]/g, ' ');
  return /\bcc ?0\b|\bcc by\b|public domain|creativecommons\.org\/(licenses\/by\/|publicdomain)/.test(l) && !/\bnc\b|\/by nc/.test(l);
};

/** Lists that serve every query of a run are fetched once. A failure is not kept. */
const fetched = new WeakMap<Http, Map<string, Promise<any>>>();
function once<T>(http: Http, url: string, load: (url: string) => Promise<T>): Promise<T> {
  const cache = fetched.get(http) ?? new Map<string, Promise<any>>();
  fetched.set(http, cache);
  if (!cache.has(url)) cache.set(url, load(url).catch(e => { cache.delete(url); throw e; }));
  return cache.get(url)!;
}

/** Some services ask for a pause between two requests: 5 seconds for GDELT, 3 for arXiv. */
const nextTurn = new Map<string, number>();
async function turn(service: string, pauseMs: number): Promise<void> {
  const now = Date.now();
  const wait = Math.max(0, (nextTurn.get(service) ?? 0) - now);
  nextTurn.set(service, now + wait + pauseMs);
  if (wait) await new Promise(r => setTimeout(r, wait));
}

export const OPEN_SOURCES: OpenSource[] = [
  {
    id: 'federal-register', kind: 'official', what: 'US rules, notices and presidential documents', licence: 'US public domain',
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
    id: 'govinfo', kind: 'official', what: 'US Congress: hearings, reports, bills, laws', licence: 'US public domain', key: 'DATA_GOV_API_KEY',
    async find(q, http, key) {
      const d = await http.post(`https://api.govinfo.gov/search?api_key=${enc(key)}`, { query: shortQuery(q), pageSize: 25, offsetMark: '*', sorts: [{ field: 'score', sortOrder: 'DESC' }] });
      // CREC holds floor speeches: a member's opinion, not an official document. CMR exists in PDF only.
      return list(d?.results).filter(r => r.packageId && !/^(CREC|CMR)-/.test(r.packageId) && (r.dateIssued ?? '') >= yearsAgo(8)).slice(0, 8).map(r => ({
        title: clean(r.title), date: day(r.dateIssued), text: '', publisher: clean(r.governmentAuthor?.[0]) || 'US Government Publishing Office', type: 'official document',
        url: `https://www.govinfo.gov/content/pkg/${r.packageId}/html/${r.granuleId ?? r.packageId}.htm`,
      }));
    },
  },
  {
    id: 'eur-lex', kind: 'official', what: 'EU law and Commission documents', licence: 'free reuse, Decision 2011/833/EU',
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
    id: 'world-bank', kind: 'official', what: 'World Bank reports and working papers', licence: 'mostly CC BY',
    async find(q, http) {
      const d = await http.get(`https://search.worldbank.org/api/v3/wds?format=json&qterm=${enc(shortQuery(q))}&rows=6&fl=docdt,abstracts,display_title,url,docty`);
      return list(d?.documents).filter(r => r?.display_title).map(r => ({
        title: clean(r.display_title), url: String(r.url ?? '').replace(/^http:/, 'https:'), text: clean(r.abstracts?.['cdata!'] ?? r.abstracts), date: day(r.docdt), publisher: 'World Bank', type: 'official document',
      }));
    },
  },
  {
    // Harvard Dataverse refuses programs (403) and registers its datasets here, under this prefix.
    // Measured on the service: three words take 20 s and find nothing, two take 10 s. The match filter does the rest.
    id: 'datacite', kind: 'research', what: 'Research datasets of Harvard Dataverse', licence: 'metadata CC0',
    async find(q, http) {
      const d = await http.get(`https://api.datacite.org/dois?query=${enc(`titles.title:(${shortQuery(q).split(' ').slice(0, 2).join(' AND ')})`)}&prefix=10.7910&resource-type-id=dataset&page[size]=8`, 25_000);
      return list(d?.data).map(r => r.attributes ?? {}).filter(a => a.doi && a.titles?.[0]?.title).map(a => ({
        title: clean(a.titles[0].title), url: `https://doi.org/${a.doi}`, text: clean(list(a.descriptions).map(x => x.description).join(' ')),
        date: day(a.published ?? a.publicationYear), publisher: clean(a.publisher?.name ?? a.publisher), type: 'research dataset, read as description',
      }));
    },
  },
  {
    id: 'europe-pmc', kind: 'research', what: 'Life sciences and public health, open licences only', licence: 'CC BY or CC0, others refused',
    async find(q, http) {
      const d = await http.get(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${enc(`${shortQuery(q)} AND OPEN_ACCESS:y`)}&format=json&resultType=core&pageSize=8`);
      return list(d?.resultList?.result).filter(r => r.doi && reusable(r.license)).map(r => ({
        title: clean(r.title), url: `https://doi.org/${r.doi}`, text: clean(r.abstractText), date: day(r.firstPublicationDate), publisher: r.journalInfo?.journal?.title, type: 'academic paper, read as abstract',
      }));
    },
  },
  {
    id: 'reliefweb', kind: 'analysis', what: 'UN and humanitarian field reports', licence: 'read and cited, never redistributed', key: 'RELIEFWEB_APPNAME',
    async find(q, http, key) {
      const fields = ['title', 'body', 'url_alias', 'date.original', 'source.name'].map(f => `fields[include][]=${f}`).join('&');
      const d = await http.get(`https://api.reliefweb.int/v2/reports?appname=${enc(key)}&query[value]=${enc(shortQuery(q))}&query[operator]=AND&limit=6&${fields}`);
      return list(d?.data).map(r => r.fields ?? {}).filter(f => f.title).map(f => ({
        title: clean(f.title), url: f.url_alias, text: clean(f.body), date: day(f.date?.original), publisher: f.source?.[0]?.name ?? 'ReliefWeb', type: 'field report',
      }));
    },
  },
  {
    id: 'gov-uk', kind: 'official', what: 'UK government policy papers, statements, treaties', licence: 'Open Government Licence v3',
    async find(q, http) {
      const d = await http.get(`https://www.gov.uk/api/search.json?q=${enc(shortQuery(q))}&count=8&fields=title,description,link,public_timestamp,organisations`);
      return list(d?.results).filter(r => String(r.link).startsWith('/')).map(r => ({
        title: clean(r.title), url: `https://www.gov.uk${r.link}`, text: '', hint: clean(r.description), date: day(r.public_timestamp), publisher: r.organisations?.[0]?.title ?? 'UK Government', type: 'official document',
      }));
    },
  },
  {
    id: 'crs', kind: 'analysis', what: 'Congressional Research Service reports, full text', licence: 'US public domain',
    async find(q, http) {
      const [head, ...rows] = await once(http, 'https://www.everycrsreport.com/reports.csv', async u => parseCsv(await http.text(u)));
      const at = (n: string) => head.indexOf(n);
      const [num, title, date, html] = [at('number'), at('title'), at('latestPubDate'), at('latestHTML')];
      if (Math.min(num, title, date, html) < 0) throw new Error('unexpected columns');
      return rows.filter(r => r[html] && r[date] >= yearsAgo(10)).map(r => ({
        title: clean(r[title]), url: `https://www.everycrsreport.com/reports/${r[num]}.html`, readAt: `https://www.everycrsreport.com/${r[html]}`,
        text: '', date: day(r[date]), publisher: 'Congressional Research Service', type: 'government research report',
      })).map(p => ({ p, s: matchScore(q, p) })).filter(x => x.s >= MIN_MATCH)
        .sort((a, b) => b.s - a.s || (b.p.date ?? '').localeCompare(a.p.date ?? '')).slice(0, 6).map(x => x.p);
    },
  },
  {
    id: 'institutes', kind: 'analysis', what: `${FEEDS.length} feeds of institutes and international bodies, latest posts`, licence: 'read and cited, never redistributed',
    async find(q, http) {
      const all = await Promise.all(FEEDS.map(([publisher, url, type]) => once(http, url, async u => {
        try { return await readFeed(await http.text(u), publisher, type); } catch { return []; }
      })));
      if (!all.some(f => f.length)) throw new Error('no feed answers');
      // Some feeds carry their archive, and a summary can hold the words by chance: recent posts, with the subject in the title.
      return all.flat().filter(p => (p.date ?? '') >= yearsAgo(2) && matchScore(q, p) >= MIN_MATCH && matchScore(q, { ...p, hint: '' }) > 1 / 3);
    },
  },
  {
    id: 'openalex', kind: 'research', what: 'Papers of the last three years, beyond our own index', licence: 'metadata and abstracts CC0',
    async find(q, http) {
      const key = process.env.OPENALEX_API_KEY ? `&api_key=${enc(process.env.OPENALEX_API_KEY)}` : '';
      const d = await http.get(`https://api.openalex.org/works?search=${enc(shortQuery(q))}&filter=has_abstract:true,is_retracted:false,from_publication_date:${yearsAgo(3)}&per-page=25${key}`);
      // Anyone can register a DOI. Keep the journals that OpenAlex counts as core or that DOAJ has reviewed.
      const vetted = (r: any) => r.primary_location?.source?.is_core === true || r.primary_location?.source?.is_in_doaj === true;
      return list(d?.results).filter(r => r.doi && vetted(r)).map(r => ({
        title: clean(r.title), url: r.doi, text: clean(invertedIndexToText(r.abstract_inverted_index)), date: day(r.publication_date), publisher: r.primary_location?.source?.display_name, type: 'academic paper, read as abstract',
      }));
    },
  },
  // HAL and arXiv have their own quota: research goes on when OpenAlex refuses. DOAJ is out, it answers programs with a 403.
  {
    id: 'hal', kind: 'research', what: 'French public research', licence: 'metadata CC0',
    async find(q, http) {
      const first = (x: any) => (Array.isArray(x) ? x[0] : x);
      const d = await http.get(`https://api.archives-ouvertes.fr/search/?q=${enc(shortQuery(q).split(' ').join(' AND '))}&wt=json&rows=8&fl=docid,title_s,abstract_s,producedDate_tdate,doiId_s,uri_s`);
      return list(d?.response?.docs).filter(r => r.title_s && r.uri_s).map(r => ({
        title: clean(first(r.title_s)), url: r.doiId_s ? `https://doi.org/${r.doiId_s}` : r.uri_s, text: clean(list(typeof r.abstract_s === 'string' ? [r.abstract_s] : r.abstract_s).join(' ')), date: day(r.producedDate_tdate), publisher: 'HAL', type: 'academic paper, read as abstract',
      }));
    },
  },
  {
    id: 'arxiv', kind: 'research', what: 'Preprints: AI, physics, economics', licence: 'metadata and abstracts CC0',
    async find(q, http) {
      await turn('arxiv', 3500);
      const xml = await http.text(`https://export.arxiv.org/api/query?search_query=${enc(shortQuery(q).split(' ').map(w => `all:${w}`).join(' AND '))}&max_results=8&sortBy=relevance`);
      const tag = (entry: string, name: string) => clean(entry.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]);
      return (xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? []).map(e => ({
        title: tag(e, 'title'), url: tag(e, 'id').replace(/^http:/, 'https:'), text: tag(e, 'summary'), date: day(tag(e, 'published')), publisher: 'arXiv', type: 'preprint, read as abstract',
      }));
    },
  },
  {
    id: 'osti', kind: 'research', what: 'US Department of Energy laboratories: energy, nuclear, materials', licence: 'US government, abstracts',
    async find(q, http) {
      const d = await http.get(`https://www.osti.gov/api/v1/records?q=${enc(shortQuery(q).split(' ').slice(0, 3).join(' AND '))}&rows=8`);
      return list(d).filter(r => r.osti_id).map(r => ({
        title: clean(r.title), url: `https://www.osti.gov/biblio/${r.osti_id}`, text: clean(r.description ?? r.abstract), date: day(r.publication_date), publisher: clean(list(r.research_orgs)[0]) || 'US Department of Energy, OSTI', type: 'government research report, read as abstract',
      }));
    },
  },
  {
    id: 'gdelt', kind: 'press', what: 'World press of the last three months, by date and country', licence: 'free for any use with credit, articles read on their own site',
    async find(q, http) {
      await turn('gdelt', 6000);
      const d = await http.get(`https://api.gdeltproject.org/api/v2/doc/doc?query=${enc(`${shortQuery(q).split(' ').slice(0, 4).join(' ')} sourcelang:english`)}&mode=ArtList&maxrecords=20&format=json&sort=HybridRel&timespan=3months`);
      return list(d?.articles).map(r => ({
        title: clean(r.title), url: r.url, text: '', date: String(r.seendate ?? '').replace(/^(\d{4})(\d{2})(\d{2}).*/, '$1-$2-$3') || undefined, publisher: r.domain,
      }));
    },
  },
];

const MIN_TEXT = 600;
/** Pages opened per kind before giving up. */
const TRIES = 4;
/** Share of the query's words a document must carry to be worth reading. */
const MIN_MATCH = 0.5;
/** Stricter once the text is open: a title alone can be too short to judge. */
const MIN_MATCH_READ = 0.75;

export function matchScore(query: string, page: WebPage): number {
  const words = keywords(query).filter(w => !/^\d+$/.test(w));
  const text = `${page.title} ${page.hint ?? ''} ${page.text}`.toLowerCase();
  return words.length ? words.filter(w => text.includes(w)).length / words.length : 0;
}

export async function searchOpenSources(
  query: string,
  deps: { http: Http; read: (url: string) => Promise<string>; env: Record<string, string | undefined>; isRetracted: (doi: string) => Promise<boolean>; log: (l: string) => void; failures?: Map<string, number> },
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
      return pages.map(p => ({ p, kind: s.kind }));
    } catch (e) {
      deps.failures?.set(s.id, failed + 1);
      // Never log the address: it can carry a key.
      deps.log(`[writer-v2] open source ${s.id}: unavailable (${((e as Error).message ?? '').split(/https?:/)[0].slice(0, 80)})`);
      return [];
    }
  }));
  const ranked = found.flat().map(({ p, kind }) => ({ p, kind, score: matchScore(query, p), title: matchScore(query, { ...p, text: '', hint: '' }), penalty: p.type?.startsWith('preprint') ? 0.2 : 0 })).filter(x => x.score >= MIN_MATCH)
    .sort((a, b) => (b.score + b.title / 2 - b.penalty) - (a.score + a.title / 2 - a.penalty) || (b.p.date ?? '').localeCompare(a.p.date ?? ''));
  const best = await Promise.all(KINDS.map(async kind => {
    for (const { p } of ranked.filter(x => x.kind === kind).slice(0, TRIES)) {
      const doi = p.url.match(/^https:\/\/doi\.org\/(.+)$/)?.[1];
      if (doi && await deps.isRetracted(doi)) continue;
      const opened = p.text.length >= MIN_TEXT || doi ? '' : await deps.read(p.readAt ?? p.url);
      const text = opened || p.text;
      if (text.length < MIN_TEXT) continue;
      // An opened page answers for itself, without its title. One passage must carry the words together: a long law contains them all somewhere.
      const passage = bestWindow(text, keywords(query), 3000).text;
      if (matchScore(query, { ...p, hint: '', title: opened ? '' : p.title, text: passage }) >= MIN_MATCH_READ) return { ...p, text };
    }
    return null;
  }));
  return best.filter((p): p is NonNullable<typeof p> => p !== null);
}
