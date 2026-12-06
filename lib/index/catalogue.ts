/**
 * Open-source atlas of the NomosX index — every bulk/protocol source we can
 * legally build on, with its licence and ingestion status. This file is the
 * roadmap: `scripts/index/probe-oai.ts` checks the OAI endpoints live, and a
 * source moves to `wired` only when an ingester exists and was run.
 *
 * commercialOk=false → never ingested (NomosX is a product). When a dump
 * mixes licences (PMC, arXiv), only the commercial-compatible part is used.
 */

export type Access = 'bulk' | 'oai' | 'api' | 'sitemap';
export type Status = 'wired' | 'todo' | 'excluded';

export interface CatalogueEntry {
  id: string;
  what: string;
  scope: string;
  access: Access;
  where: string;
  licence: string;
  commercialOk: boolean;
  status: Status;
  note?: string;
}

export const CATALOGUE: CatalogueEntry[] = [
  // ── Scholarly backbone (metadata, citations) ────────────────────────────
  { id: 'openalex-snapshot', what: 'Works, authors, institutions, topics', scope: '~476M works', access: 'bulk', where: 's3://openalex/data (public, no account)', licence: 'CC0', commercialOk: true, status: 'wired', note: 'scripts/index/ingest-openalex-snapshot.ts; free snapshot refreshed quarterly' },
  { id: 'crossref-public-file', what: 'All Crossref DOI metadata (references, funders, retractions)', scope: '~180M records, 208 GB', access: 'bulk', where: 'Academic Torrents (free) or requester-pays S3', licence: 'facts / CC0 for most fields', commercialOk: true, status: 'todo', note: 'mostly redundant with OpenAlex; useful for references + Retraction Watch flags' },
  { id: 'openaire-graph', what: 'Publications, datasets, EU/national projects + funding links', scope: '~218M publications, 3.9M projects', access: 'bulk', where: 'Zenodo (OpenAIRE Graph dump, ~2.5 TB raw)', licence: 'CC BY 4.0', commercialOk: true, status: 'wired', note: 'scripts/index/ingest-openaire-projects.ts — projects only (grant context for foresight)' },
  { id: 'opencitations', what: 'Citation links + citation counts', scope: '~2.56B citations', access: 'bulk', where: 'download.opencitations.net', licence: 'CC0', commercialOk: true, status: 'todo', note: 'counts CSV is small; full graph for snowballing offline' },
  { id: 's2-datasets', what: 'Papers, abstracts, citations with contexts + intents', scope: '200M+ papers', access: 'bulk', where: 'S2 Datasets API (free key)', licence: 'mixed — check per dataset', commercialOk: true, status: 'todo', note: 'citation contexts/intents = our "smart citations" at scale; abstracts only where licence allows' },
  { id: 's2orc-fulltext', what: 'Parsed OA full text', scope: '~8M+ papers', access: 'bulk', where: 'S2 Datasets', licence: 'CC BY-NC 4.0', commercialOk: false, status: 'excluded' },
  { id: 'unpaywall', what: 'Legal OA copies by DOI', scope: '120M+ DOIs', access: 'bulk', where: 'folded into the OpenAlex snapshot', licence: 'CC0', commercialOk: true, status: 'wired', note: 'standalone snapshots discontinued; data feed is paid — use OpenAlex locations' },
  { id: 'core-dataset', what: 'OA full texts from 14k repositories', scope: '~49M full texts', access: 'bulk', where: 'core.ac.uk dataset', licence: 'recent dumps under paid licence', commercialOk: false, status: 'excluded', note: 'API still usable per query (existing provider)' },

  // ── Full text, commercial-compatible subsets ───────────────────────────
  { id: 'pmc-oa-commercial', what: 'Biomedical/public-health full text (JATS + plain text)', scope: 'millions of articles', access: 'bulk', where: 's3://pmc-oa-opendata (no account)', licence: 'CC0/BY/BY-SA/BY-ND subset only', commercialOk: true, status: 'todo', note: 'FTP bulk ends Aug 2026 → cloud only; filter license field' },
  { id: 'arxiv', what: 'Preprints (econ, q-fin, cs.CY, physics.soc-ph)', scope: '~2.5M papers', access: 'oai', where: 'arXiv OAI-PMH (metadata, free); PDFs on requester-pays S3', licence: 'per-paper', commercialOk: true, status: 'wired', note: 'metadata via OAI harvester; full text on demand' },

  // ── Repositories (OAI-PMH harvester) ───────────────────────────────────
  { id: 'hal', what: 'French open archive', scope: '~4M records', access: 'oai', where: 'HAL OAI-PMH', licence: 'metadata open', commercialOk: true, status: 'wired' },
  { id: 'theses-fr', what: 'All French PhD theses since 1985', scope: '~500k', access: 'api', where: 'theses.fr API (ABES)', licence: 'Licence Ouverte (Etalab)', commercialOk: true, status: 'wired', note: 'scripts/index/ingest-theses-fr.ts — PhD-engine differentiator' },
  { id: 'econstor', what: 'Economics working papers (ZBW)', scope: '~300k', access: 'oai', where: 'EconStor OAI-PMH', licence: 'metadata open; most full texts CC', commercialOk: true, status: 'wired' },
  { id: 'ssoar', what: 'Social science open access (GESIS)', scope: '~70k', access: 'oai', where: 'SSOAR OAI-PMH', licence: 'metadata open', commercialOk: true, status: 'wired' },
  { id: 'openedition', what: 'Humanities/social science journals + books (FR)', scope: '~600k', access: 'oai', where: 'OpenEdition OAI', licence: 'metadata open', commercialOk: true, status: 'wired' },
  { id: 'persee', what: 'Historical French social-science journals', scope: '~800k', access: 'oai', where: 'Persée OAI', licence: 'metadata open', commercialOk: true, status: 'wired' },
  { id: 'zenodo', what: 'Reports, datasets, grey literature', scope: '~4M', access: 'oai', where: 'Zenodo OAI-PMH', licence: 'per record', commercialOk: true, status: 'wired' },
  { id: 'wb-okr', what: 'World Bank Open Knowledge Repository', scope: '~40k reports', access: 'oai', where: 'OKR DSpace OAI', licence: 'mostly CC BY', commercialOk: true, status: 'wired' },
  { id: 'fraser', what: 'Fed + US economic policy history', scope: '~1M pages', access: 'oai', where: 'FRASER OAI-PMH', licence: 'mostly public domain; some restricted', commercialOk: true, status: 'wired' },
  { id: 'doaj', what: 'OA journal articles', scope: '~10M', access: 'oai', where: 'DOAJ OAI (articles)', licence: 'CC0 metadata', commercialOk: true, status: 'wired' },
  { id: 'repec', what: 'Economics working papers', scope: '~1M+ WPs', access: 'bulk', where: 'publisher archives via remi (Guilford protocol)', licence: 'open metadata', commercialOk: true, status: 'wired', note: 'scripts/index/harvest-repec.ts — ReDIF crawler over archive directories' },

  // ── Policy, institutional, legal (the think-tank layer) ────────────────
  { id: 'institutional-sitemaps', what: 'Think tanks, IGOs, central banks, ministries — publication pages', scope: '560+ institutions (feed registry)', access: 'sitemap', where: 'each site sitemap.xml, robots.txt honoured', licence: 'metadata + publisher description only', commercialOk: true, status: 'wired', note: 'scripts/index/harvest-sitemaps.ts — open alternative to Overton' },
  { id: 'un-digital-library', what: 'UN resolutions, SG reports, speeches, voting', scope: '~760k docs, 376k speeches', access: 'oai', where: 'UNDL OAI-PMH (oai_dc / marcxml)', licence: 'UN terms', commercialOk: true, status: 'wired' },
  { id: 'eur-lex-cellar', what: 'EU law + Publications Office corpus', scope: 'all acts in force, OJ', access: 'api', where: 'Cellar SPARQL + REST; datadump (EU Login)', licence: 'free reuse (Decision 2011/833/EU)', commercialOk: true, status: 'todo', note: 'existing eur-lex provider is query-time; bulk = acts in force dump' },
  { id: 'ecb-speeches', what: 'All ECB speeches, full text', scope: '~3k', access: 'bulk', where: 'ECB CSV (monthly)', licence: 'ECB reuse with attribution', commercialOk: true, status: 'wired', note: 'scripts/index/ingest-ecb-speeches.ts' },
  { id: 'bis-speeches', what: "Central bankers' speeches since 1996", scope: '~20k', access: 'bulk', where: 'bis.org zip', licence: 'non-commercial', commercialOk: false, status: 'excluded' },
  { id: 'parlamint', what: 'Parliamentary debates, 29 European parliaments', scope: '1B+ words, 2015→', access: 'bulk', where: 'CLARIN.SI', licence: 'CC BY 4.0', commercialOk: true, status: 'wired', note: 'scripts/index/ingest-parlamint.ts — substantive non-chair speeches; English MT version exists' },
  { id: 'govinfo', what: 'US Congress, CRS reports, Federal Register', scope: 'millions', access: 'bulk', where: 'govinfo.gov bulk data', licence: 'US public domain', commercialOk: true, status: 'todo' },
  { id: 'dila-legifrance', what: 'French law, JORF, debates', scope: 'complete', access: 'bulk', where: 'echanges.dila.gouv.fr open data', licence: 'Licence Ouverte', commercialOk: true, status: 'todo' },
  { id: 'overton', what: 'Policy documents index', scope: '~17.5M docs', access: 'api', where: 'overton.io', licence: 'commercial subscription', commercialOk: false, status: 'excluded', note: 'what institutional-sitemaps replaces' },
  { id: 'common-crawl', what: 'Web archive — fallback for sites without sitemaps', scope: '2B+ pages per crawl', access: 'bulk', where: 's3://commoncrawl (URL index in Parquet)', licence: 'Common Crawl ToU', commercialOk: true, status: 'todo', note: 'query the URL index by institution domain, fetch only matching WARC records' },
];

/** OAI-PMH endpoints for the generic harvester. `probe-oai` verifies them (Identify). */
export const OAI_ENDPOINTS: Array<{ provider: string; base: string; sets?: string[]; issuer: string }> = [
  { provider: 'hal', base: 'https://api.archives-ouvertes.fr/oai/hal', issuer: 'HAL' },
  { provider: 'arxiv', base: 'https://oaipmh.arxiv.org/oai', sets: ['econ', 'q-fin'], issuer: 'arXiv' },
  { provider: 'econstor', base: 'https://www.econstor.eu/oai/request', issuer: 'EconStor (ZBW)' },
  { provider: 'ssoar', base: 'https://www.ssoar.info/OAIHandler/request', issuer: 'SSOAR (GESIS)' },
  { provider: 'openedition', base: 'https://oai.openedition.org/', issuer: 'OpenEdition' },
  { provider: 'persee', base: 'http://oai.persee.fr/oai', issuer: 'Persée' },
  { provider: 'zenodo', base: 'https://zenodo.org/oai2d', issuer: 'Zenodo' },
  { provider: 'wb-okr', base: 'https://openknowledge.worldbank.org/server/oai/request', issuer: 'World Bank' },
  { provider: 'fraser', base: 'https://fraser.stlouisfed.org/oai', issuer: 'FRASER (St. Louis Fed)' },
  { provider: 'doaj', base: 'https://doaj.org/oai.article', issuer: 'DOAJ' },
  { provider: 'un-digital-library', base: 'https://digitallibrary.un.org/oai2d', issuer: 'United Nations' },
];
