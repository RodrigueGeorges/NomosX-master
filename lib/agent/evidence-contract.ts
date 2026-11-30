/**
 * Evidence Contract — typed evidence needs → deterministic provider routing
 * → post-scout composition contract (Phase 1 of the correction plan).
 *
 * A forecast/policy question derives typed needs from its own content:
 *   state-of-play → recent news    decision   → official sources
 *   base rates    → analogues      drivers    → academic / think tanks
 *   numbers       → data series    consensus  → prediction markets
 *
 * After the scout, the corpus must satisfy a composition contract:
 *   ≥3 recent news sources, ≥1 official or data-series source, ≥70%
 *   in-domain providers. Unmet needs surface as `need_unfilled:<type>`
 *   motifs for the corrective loop — never a direct refusal.
 */

import { detectPolicyQuestion, hasDatedHorizon, isRecentSource, type CorpusSourceLike } from './corpus-quotas';

// ─── Typed needs ──────────────────────────────────────────────────────────

export type EvidenceNeed = 'news' | 'official' | 'series' | 'base_rate' | 'academic' | 'markets';

export interface NeedSpec {
  type: EvidenceNeed;
  /** critical needs are checked by the composition contract */
  critical: boolean;
  minSources: number;
  reason: string;
}

const FORECAST_RE = /\b(will|would|forecast|predict|expected to|likely to|chances? (of|that)|probabilit|by\s+20\d{2}|in\s+20\d{2})\b/i;
const EVENT_RE = /\b(elect|coalition|government|cabinet|parliament|summit|referendum|vote|negotiat|conflict|war|ceasefire|sanction|coup|resign|appoint|impeach|strike|protest|default|recession|bankruptcy|merger|acquisition|launch|deploy|invade|attack)\b/i;
const INSTITUTION_RE = /\b(government|parliament|congress|senate|minister|president|central bank|federal reserve|ecb|regulator|commission|council|treaty|legislation|court|tribunal|un\b|nato|eu\b|cortes|assembl|bundestag)\b/i;
const QUANT_RE = /\b(percent|per cent|%|gdp|inflation|unemployment|interest rate|exchange rate|price|cost|emissions?|capacity|production|output|deficit|debt|population|million|billion|tonnes?|mw|gwh|index|rate of)\b/i;
const MECHANISM_RE = /\b(why|how|driver|mechanism|cause|effect of|impact of|influence|determinant|factor)\b/i;

/**
 * Derive the typed evidence needs of a question. Deterministic — the same
 * question always produces the same needs so scout routing, the probe and
 * the contract all evaluate identical requirements.
 */
export function deriveEvidenceNeeds(question: string): NeedSpec[] {
  const forecast = FORECAST_RE.test(question) || hasDatedHorizon(question);
  const policy = detectPolicyQuestion(question) || INSTITUTION_RE.test(question);
  const event = EVENT_RE.test(question);
  const quant = QUANT_RE.test(question);
  const needs: NeedSpec[] = [];

  if (forecast || event || policy) {
    needs.push({ type: 'news', critical: true, minSources: 3, reason: 'state of play / actualité récente' });
  }
  if (policy || forecast) {
    needs.push({ type: 'official', critical: true, minSources: 1, reason: 'décision / source officielle ou série de données' });
  }
  if (quant) {
    needs.push({ type: 'series', critical: false, minSources: 1, reason: 'chiffres / séries statistiques' });
  }
  if (forecast) {
    needs.push({ type: 'base_rate', critical: false, minSources: 1, reason: 'fréquence de base / analogues historiques' });
    needs.push({ type: 'markets', critical: false, minSources: 1, reason: 'consensus / marchés de prédiction' });
  }
  if (MECHANISM_RE.test(question) || needs.length === 0) {
    needs.push({ type: 'academic', critical: false, minSources: 2, reason: 'moteurs / littérature' });
  }
  return needs;
}

// ─── Provider capability cards ────────────────────────────────────────────

export type ProviderClass = 'news' | 'web' | 'official' | 'series' | 'academic' | 'thinktank' | 'markets' | 'niche';

const PROVIDER_CLASS: Record<string, ProviderClass> = {
  // Real-time news
  'gdelt-news': 'news', 'newsapi': 'news', 'mediastack': 'news', 'thenewsapi': 'news',
  'gnews': 'news', 'eventregistry': 'news', 'independent-media': 'news',
  'gdelt-independent': 'news', 'newsdata': 'news', 'bing-news': 'news', 'mega-press': 'news',
  // Web search (results may be news-grade but provider class is generic web)
  'apitube': 'web', 'searxng': 'web', 'exa': 'web', 'tavily': 'web', 'linkup': 'web', 'jina-search': 'web',
  // Official / institutional primary sources
  'eur-lex': 'official', 'legifrance': 'official', 'vie-publique': 'official',
  'federal-register': 'official', 'uk-legislation': 'official', 'sec-edgar': 'official',
  'propublica-congress': 'official', 'nara': 'official', 'uk-archives': 'official',
  'archives-fr': 'official', 'data-gouv': 'official', 'worldbank-docs': 'official',
  'cordis': 'official', 'overton': 'official',
  'worldbank': 'official', 'imf': 'official', 'oecd': 'official', 'eurostat': 'official',
  'ecb': 'official', 'bis': 'official', 'insee': 'official', 'un': 'official',
  'undp': 'official', 'eib': 'official', 'unctad': 'official', 'unesco': 'official',
  'odni': 'official', 'cia-foia': 'official', 'nsa': 'official', 'uk-jic': 'official',
  'nato': 'official', 'eeas': 'official', 'sgdsn': 'official', 'eda': 'official',
  'nist': 'official', 'cisa': 'official', 'enisa': 'official',
  'iaea': 'official', 'irena': 'official', 'cea': 'official',
  'ema': 'official', 'inserm': 'official', 'ecdc': 'official', 'cdc': 'official',
  'nih': 'official', 'who-direct': 'official', 'unodc': 'official', 'fao': 'official',
  'inrae': 'official', 'ademe': 'official', 'cnrs': 'official', 'france-strategie': 'official',
  'consolidated-institutions': 'official',
  'global-orgs': 'official', 'global-intelligence': 'official',
  'mega-central-banks': 'official', 'mega-stats': 'official', 'mega-un': 'official', 'mega-eu': 'official',
  // Official gazettes & treaty bodies (feed providers, same class as the
  // REGULATORY_PROVIDERS set in corpus-quotas)
  'boe': 'official', 'govinfo': 'official', 'federalregister': 'official',
  'official-journal': 'official', 'eurlex': 'official', 'conseil': 'official',
  'consilium': 'official', 'commission': 'official', 'parl': 'official',
  'lei': 'official', 'openjur': 'official', 'eu-commission': 'official',
  'eu-commission-gn': 'official', 'unoda': 'official', 'unsc': 'official',
  'opcw': 'official', 'icc': 'official', 'icj': 'official', 'ctbto': 'official',
  // Live statistics / data series
  'worldbank-data': 'series', 'ucdp': 'series', 'ilostat': 'series', 'owid': 'series',
  'comtrade': 'series', 'us-bls': 'series', 'us-census': 'series', 'acled': 'series',
  'unhcr': 'series', 'estat-jp': 'series', 'kosis': 'series', 'ons-uk': 'series',
  'ibge': 'series', 'datacommons': 'series', 'hdx': 'series', 'ocha-fts': 'series',
  'reliefweb': 'series', 'eia': 'series', 'vdem': 'series', 'fred': 'series',
  'openaq': 'series', 'ember': 'series', 'un-sdg': 'series', 'usgs': 'series',
  'nasa-power': 'series', 'gleif': 'series', 'opensanctions': 'series',
  'open-meteo': 'series', 'coingecko': 'series', 'frankfurter': 'series',
  'celestrak': 'series', 'usgs-water': 'series', 'nhtsa': 'series', 'swpc': 'series',
  'nws': 'series', 'socrata': 'series', 'safecast': 'series', 'launchlibrary': 'series',
  'openfda': 'series', 'defillama': 'series', 'cisa-kev': 'series', 'first-epss': 'series',
  'osv': 'series', 'jpl-sbdb': 'series', 'nager-date': 'series',
  // Think tanks & policy analysis
  'global-think-tanks': 'thinktank', 'mega-thinktanks': 'thinktank',
  'lawzero': 'thinktank', 'govai': 'thinktank', 'iaps': 'thinktank', 'caip': 'thinktank',
  'aipi': 'thinktank', 'cset': 'thinktank', 'ainow': 'thinktank', 'datasociety': 'thinktank',
  'abundance': 'thinktank', 'caidp': 'thinktank', 'scsp': 'thinktank', 'ifp': 'thinktank',
  'cdt': 'thinktank', 'brookings': 'thinktank', 'fai': 'thinktank', 'cnas': 'thinktank',
  'rand': 'thinktank', 'newamerica': 'thinktank', 'aspen-digital': 'thinktank',
  'rstreet': 'thinktank', 'ecfr': 'thinktank', 'swp': 'thinktank', 'sipri': 'thinktank',
  'iai': 'thinktank', 'iddri': 'thinktank', 'terra-nova': 'thinktank',
  'shift-project': 'thinktank', 'club-of-rome': 'thinktank', 'millennium-project': 'thinktank',
  // Markets & consensus
  'predictit': 'markets', 'polymarket': 'markets', 'metaculus': 'markets', 'manifold': 'markets',
};

const ACADEMIC_RE = /^(openalex|crossref|semanticscholar|semantic-scholar-graph|arxiv|doaj|europepmc|hal|base|core|ssrn|repec|nber|thesesfr|thesesfr-hal|openaire|zenodo|plos|pubmed|isidore|persee|philpapers|eric|cyberleninka|wanfang|jstage|scielo|elibrary-ru|opencitations|dimensions|lens|springer|osti|datacite|google-books|internet-archive|hathitrust|open-library|jstor|unpaywall|psychology|sociology|history|geography|chemistry|biology|political-science|business|dblp|zbmath|hf-papers|allen-ai|max-planck|eth-zurich|inria|ens|mega-academia|data-europa|ietf|stackexchange|wikipedia-search|wikidata|global-science|mega-civil-society|mega-development|ipcc)$/;
const Niche_RE = /^(musicbrainz|radiobrowser|gbif|inaturalist|obis|worms|smithsonian|osm-taginfo|pdf-extractor|source-id|stats-data|stats-keys|ror|semantic-scholar-api)$/;

/** The capability class of a provider — what need type its output fills. */
export function providerClass(provider: string | null | undefined): ProviderClass {
  const p = (provider ?? '').toLowerCase();
  if (!p) return 'academic';
  if (PROVIDER_CLASS[p]) return PROVIDER_CLASS[p];
  if (ACADEMIC_RE.test(p)) return 'academic';
  if (Niche_RE.test(p)) return 'niche';
  return 'academic';
}

// ─── Domain allowlist (1.1: no biomedical/ML providers outside their domain) ──

/**
 * Providers scoped to a domain family. A source from one of these only counts
 * as in-domain when the question's detected domain matches — everything else
 * is domain-agnostic ('all').
 */
const DOMAIN_SCOPED: Record<string, string[]> = {
  pubmed: ['health', 'medical'], europepmc: ['health', 'medical'], 'who-gho': ['health', 'medical'],
  ema: ['health', 'medical'], inserm: ['health', 'medical'], ecdc: ['health', 'medical'],
  cochrane: ['health', 'medical'], cdc: ['health', 'medical'], nih: ['health', 'medical'],
  'who-direct': ['health', 'medical'], openfda: ['health', 'medical'], biology: ['health', 'medical', 'environment'],
  dblp: ['computer_science', 'ai', 'technology'], zbmath: ['mathematics'], 'hf-papers': ['ai', 'computer_science', 'technology'],
  chemistry: ['chemistry', 'environment'], eric: ['social_sciences'], philpapers: ['humanities'],
  persee: ['humanities', 'history', 'social_sciences'], psychology: ['social_sciences', 'health'],
  fao: ['environment', 'climate', 'economics'], unodc: ['security', 'geopolitics', 'law'],
  celestrak: ['technology'], launchlibrary: ['technology'], 'jpl-sbdb': ['physics'],
  'nasa-power': ['energy', 'climate', 'environment'], swpc: ['physics'],
  gbif: ['environment'], inaturalist: ['environment'], obis: ['environment'], worms: ['environment'],
  musicbrainz: ['niche'], radiobrowser: ['niche'], 'nager-date': ['niche'], 'osm-taginfo': ['niche'],
  'open-meteo': ['climate', 'environment'], safecast: ['environment'],
  'cisa-kev': ['cyber', 'security'], 'first-epss': ['cyber', 'security'], osv: ['cyber', 'security'],
  coingecko: ['finance', 'economics'], defillama: ['finance', 'economics'], frankfurter: ['finance', 'economics'],
  gleif: ['finance', 'economics', 'law'], opensanctions: ['law', 'geopolitics', 'security'],
  'stackexchange': ['technology', 'computer_science'],
};

/** Foreign-language academic archives are in-domain only for matching regions. */
const REGIONAL: Record<string, string[]> = {
  cyberleninka: ['asia', 'geopolitics'], 'elibrary-ru': ['asia', 'geopolitics'],
  wanfang: ['asia'], jstage: ['asia'], scielo: ['latin_america'],
  thesesfr: ['france', 'european_policy'], 'thesesfr-hal': ['france', 'european_policy'],
  hal: ['france', 'european_policy'], legifrance: ['france'], 'vie-publique': ['france'],
  insee: ['france'], 'data-gouv': ['france'], 'france-strategie': ['france'],
  'archives-fr': ['france', 'history'], inrae: ['france', 'environment'],
  ademe: ['france', 'environment', 'energy'], cnrs: ['france'], ens: ['france'],
  'estat-jp': ['asia'], kosis: ['asia'], 'uk-archives': ['history'],
  'uk-legislation': ['law'], 'ons-uk': ['economics'], ibge: ['latin_america'],
};

/**
 * Is a provider admissible for the detected question domain? Unscoped
 * providers are domain-agnostic. 'default'/'niche' domains admit nothing
 * scoped (scoped providers still return true for niche questions only when
 * the domain literally matches).
 */
export function isProviderInDomain(provider: string | null | undefined, domain: string): boolean {
  const p = (provider ?? '').toLowerCase();
  if (!p || !domain || domain === 'default') return true;
  const scoped = DOMAIN_SCOPED[p] ?? REGIONAL[p];
  if (!scoped) return true;
  return scoped.includes(domain);
}

/** Fraction of sources whose provider is admissible for the question domain. */
export function domainShare(sources: CorpusSourceLike[], domain: string): { share: number; inDomain: number; total: number; outOfDomain: string[] } {
  const total = sources.length;
  if (total === 0) return { share: 1, inDomain: 0, total: 0, outOfDomain: [] };
  let inDomain = 0;
  const outProviders = new Set<string>();
  for (const s of sources) {
    if (isProviderInDomain(s.provider, domain)) inDomain++;
    else if (s.provider) outProviders.add(s.provider);
  }
  return { share: inDomain / total, inDomain, total, outOfDomain: [...outProviders] };
}

// ─── Web corroboration (1.4) ─────────────────────────────────────────────

export interface WebCorroboration {
  webSources: number;
  distinctProviders: number;
  /** a lone web provider carrying all web evidence is uncorroborated */
  corroborated: boolean;
  providers: string[];
}

export function webCorroboration(sources: CorpusSourceLike[]): WebCorroboration {
  const web = sources.filter(s => providerClass(s.provider) === 'web' || providerClass(s.provider) === 'news');
  const providers = [...new Set(web.map(s => (s.provider ?? '').toLowerCase()).filter(Boolean))];
  return {
    webSources: web.length,
    distinctProviders: providers.length,
    corroborated: web.length === 0 || providers.length >= 2,
    providers,
  };
}

// ─── Composition contract (1.2) ───────────────────────────────────────────

export interface CompositionReport {
  /** false for purely academic/descriptive questions — no news/official needed */
  applied: boolean;
  met: boolean;
  /** machine motifs: 'need_unfilled:news', 'need_unfilled:official_or_series', 'need_unfilled:domain_majority' */
  missing: string[];
  needs: NeedSpec[];
  counts: { newsRecent: number; officialOrSeries: number; domainSharePct: number };
  web: WebCorroboration;
  detail: Record<string, unknown>;
}

export function evaluateCompositionContract(args: {
  question: string;
  sources: CorpusSourceLike[];
  domain?: string;
  now?: Date;
}): CompositionReport {
  const { question, sources } = args;
  const needs = deriveEvidenceNeeds(question);
  const critical = needs.filter(n => n.critical);
  const applied = critical.length > 0;
  const domain = args.domain ?? 'default';
  const ds = domainShare(sources, domain);
  const web = webCorroboration(sources);

  const newsRecent = sources.filter(s => providerClass(s.provider) === 'news' && isRecentSource(s, 18, args.now ?? new Date())).length;
  const officialOrSeries = sources.filter(s => ['official', 'series'].includes(providerClass(s.provider))).length;

  const missing: string[] = [];
  if (applied) {
    if (critical.some(n => n.type === 'news') && newsRecent < 3) missing.push('need_unfilled:news');
    if (critical.some(n => n.type === 'official') && officialOrSeries === 0) missing.push('need_unfilled:official_or_series');
    if (ds.share < 0.7) missing.push('need_unfilled:domain_majority');
  }

  return {
    applied,
    met: missing.length === 0,
    missing,
    needs,
    counts: { newsRecent, officialOrSeries, domainSharePct: Math.round(ds.share * 100) },
    web,
    detail: {
      domain,
      outOfDomainProviders: ds.outOfDomain.slice(0, 10),
      webCorroborated: web.corroborated,
      webProviders: web.providers,
    },
  };
}

// ─── Forecast sufficiency (2.2) — post-vote contract replacing the S39
// refusal for forecast questions. Checked AFTER the question ballot and the
// forecast recalage: ≥1 recent news, ≥1 base-rate/analogue, ≥2 driver
// sources, ≥1 data series or market quote. Unmet → targeted search (§4),
// never a direct refusal. ─────────────────────────────────────────────────

const ANALOGUE_RE = /\b(precedent|histor\w*|analog\w*|previous|past|earlier|similar episode|case stud\w*|base rate|track record|prior episode|19\d{2}|20[0-1]\d)\b/i;

export interface ForecastSufficiencyReport {
  met: boolean;
  missing: string[]; // 'forecast_sufficiency:news' | ':base_rate' | ':drivers' | ':series'
  counts: { newsRecent: number; baseRate: number; drivers: number; seriesOrMarket: number };
}

export function evaluateForecastSufficiency(args: {
  sources: CorpusSourceLike[];
  stats?: Record<string, unknown>;
  now?: Date;
}): ForecastSufficiencyReport {
  const { sources, stats } = args;
  const now = args.now ?? new Date();
  const marketQuotes = ((stats?.swarmMarkets as { markets?: unknown[] } | undefined)?.markets ?? []).length;
  const newsRecent = sources.filter(s => providerClass(s.provider) === 'news' && isRecentSource(s, 18, now)).length;
  const analogues = sources.filter(s => ANALOGUE_RE.test(`${s.title ?? ''} ${s.abstract ?? ''}`)).length;
  const baseRate = analogues + (marketQuotes > 0 ? 1 : 0);
  const drivers = sources.filter(s => ['academic', 'thinktank'].includes(providerClass(s.provider))).length;
  const seriesOrMarket = sources.filter(s => providerClass(s.provider) === 'series').length + (marketQuotes > 0 ? 1 : 0);

  const missing: string[] = [];
  if (newsRecent < 1) missing.push('forecast_sufficiency:news');
  if (baseRate < 1) missing.push('forecast_sufficiency:base_rate');
  if (drivers < 2) missing.push('forecast_sufficiency:drivers');
  if (seriesOrMarket < 1) missing.push('forecast_sufficiency:series');

  return { met: missing.length === 0, missing, counts: { newsRecent, baseRate, drivers, seriesOrMarket } };
}

// ─── Targeted refill queries ──────────────────────────────────────────────

const ENTITY_STOP = new Set(['will', 'the', 'a', 'an', 'of', 'in', 'by', 'to', 'and', 'or', 'for', 'on', 'is', 'are', 'be', 'been', 'that', 'this', 'with', 'from', 'at', 'as']);

function keyTerms(question: string): string {
  const toks = question.replace(/[?!.,;:()"']/g, ' ').split(/\s+/)
    .filter(t => t.length > 2 && !ENTITY_STOP.has(t.toLowerCase()));
  return toks.slice(0, 6).join(' ');
}

/**
 * Motif → deterministic re-scout query. News refill uses the entities, not
 * the academic phrasing; official refill searches the institutional
 * vocabulary; domain-majority failure re-scouts with the domain's own terms.
 */
/**
 * Providers able to fill a missing need. A refill that re-scouts the run's
 * own provider set cannot change the corpus composition: the set that
 * produced a news-less or official-less corpus produces another one
 * (observed 2026-11-30: contract unmet with newsRecent=0, no refill effect).
 * Feed providers are dispatchable by id at runtime.
 */
export function needRefillProviders(missing: string[]): string[] {
  const out: string[] = [];
  for (const motif of missing) {
    if (motif === 'need_unfilled:news' || motif === 'forecast_sufficiency:news') {
      // class 'news' only — the contract counts providerClass === 'news';
      // generic web providers (apitube, searxng) would not fill the need.
      out.push('bing-news', 'independent-media', 'gdelt-independent', 'gdelt-news', 'newsdata', 'mega-press');
    } else if (motif === 'need_unfilled:official_or_series' || motif === 'forecast_sufficiency:series') {
      out.push('overton', 'worldbank-docs', 'un', 'oecd', 'imf', 'worldbank', 'eurostat', 'eur-lex',
        'federal-register', 'govinfo', 'worldbank-data', 'owid', 'fred', 'datacommons',
        'reliefweb', 'who-direct', 'consolidated-institutions');
    } else if (motif === 'forecast_sufficiency:base_rate' || motif === 'forecast_sufficiency:drivers') {
      out.push('overton', 'global-think-tanks', 'mega-thinktanks', 'brookings', 'rand', 'openalex', 'crossref');
    }
  }
  return [...new Set(out)];
}

export function needScoutQueries(missing: string[], question: string, domain?: string): { motif: string; query: string }[] {
  const terms = keyTerms(question);
  const out: { motif: string; query: string }[] = [];
  for (const motif of missing) {
    switch (motif) {
      case 'need_unfilled:news':
        out.push({ motif, query: `${terms} latest` });
        break;
      case 'need_unfilled:official_or_series':
        out.push({ motif, query: `${terms} official report data statistics` });
        break;
      case 'need_unfilled:domain_majority':
        out.push({ motif, query: `${domain && domain !== 'default' ? domain + ' ' : ''}${terms} analysis` });
        break;
      // Forecast-sufficiency motifs (post-vote contract, §2.2)
      case 'forecast_sufficiency:news':
        out.push({ motif, query: `${terms} latest` });
        break;
      case 'forecast_sufficiency:base_rate':
        out.push({ motif, query: `${terms} precedent historical analogues` });
        break;
      case 'forecast_sufficiency:drivers':
        out.push({ motif, query: `${terms} drivers mechanism analysis` });
        break;
      case 'forecast_sufficiency:series':
        out.push({ motif, query: `${terms} statistics data series` });
        break;
    }
  }
  return out;
}
