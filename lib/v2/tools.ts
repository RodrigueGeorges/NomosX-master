/**
 * v2 research tools — six tools, one output shape, one contract:
 * every tool accepts `beforeDate` and returns only material published
 * before it (leakage guard for the backtest).
 *
 * DATA PROFUSION: each tool cascades over every relevant provider client
 * in the repo (~100 total) — parallel wave, 20s per-provider race,
 * dedup by DOI/URL, per-provider failure isolated. No single point of
 * failure: the run keeps its evidence when OpenAlex, S2, CORE or the
 * news keys are down.
 */

export interface Evidence {
  title: string;
  url: string | null;
  date: string | null;       // ISO publication date, null if unknown
  source: string;            // which tool/provider produced it
  text: string;              // excerpt ≤ ~800 chars
}

export interface ToolInput { query: string; beforeDate?: string; limit?: number; seriesKey?: string; }
export type Tool = (input: ToolInput) => Promise<Evidence[]>;

const ok = (d: string | null | undefined, before?: string) =>
  !before || !d || d.slice(0, 10) < before.slice(0, 10);

const norm = (e: Partial<Evidence>, source: string): Evidence => ({
  title: String(e.title ?? '').slice(0, 300),
  url: e.url ?? null,
  date: e.date ?? null,
  source,
  text: String(e.text ?? '').slice(0, 800),
});

const pickDate = (r: any): string | null => {
  // Year-only → 12-31 (conservative): better to drop a borderline source
  // than to leak a post-cutoff document into the backtest.
  const raw = r.publication_date ?? r.publishedDate ?? r.published ?? r.pubDate ?? r.created ?? r.date
    ?? r.issued?.['date-parts']?.[0]?.join('-') ?? (r.year ? `${r.year}-12-31` : null);
  if (!raw) return null;
  const d = String(raw).slice(0, 10);
  return /^\d{4}(-\d{2})?(-\d{2})?$/.test(d) ? d : null;
};
const pickText = (r: any): string =>
  r.abstract ?? r.abstractText ?? r.description ?? r.summary ?? r.body ?? r.snippet ?? '';
const pickUrl = (r: any): string | null =>
  r.doi ? `https://doi.org/${String(r.doi).replace(/^https?:\/\/doi.org\//, '')}` : (r.url ?? r.link ?? r.href ?? r.id ?? null);
const pickTitle = (r: any): string => r.title ?? r.name ?? r.headline ?? '';

type ProviderRun = (q: string, n: number, before?: string) => Promise<any[]>;
interface ProviderDef { name: string; load: () => Promise<ProviderRun>; }

/** Lazy provider ref — import + export name resolved on first use. */
const P = (name: string, path: string, fn: string): ProviderDef => ({
  name,
  load: async () => {
    const m: any = await import(path);
    const f = m[fn] ?? m.default?.[fn];
    if (typeof f !== 'function') throw new Error(`${name}: no ${fn}`);
    return f as ProviderRun;
  },
});

const PER_PROVIDER_MS = 20_000;

/** One parallel wave over a provider registry: dedup, date-filter, cap. */
async function cascade(defs: ProviderDef[], tag: string, { query, beforeDate, limit = 15 }: ToolInput): Promise<Evidence[]> {
  const batches = await Promise.allSettled(defs.map(async d => {
    try {
      const run = await d.load();
      const p = run(query, Math.min(limit, 15), beforeDate);
      // Swallow late rejections — a race loser rejecting after the race
      // resolved is an unhandled rejection and crashes the process.
      p.catch(() => {});
      const r = await Promise.race([
        p,
        new Promise<any[]>((_, rej) => setTimeout(() => rej(new Error('timeout')), PER_PROVIDER_MS)),
      ]);
      return Array.isArray(r) ? r : ((r as any)?.results ?? (r as any)?.items ?? []);
    } catch {
      return [];
    }
  }));
  const seen = new Set<string>();
  const out: Evidence[] = [];
  for (const [i, b] of batches.entries()) {
    if (b.status !== 'fulfilled') continue;
    for (const r of b.value) {
      const key = String(r.doi ?? r.url ?? r.link ?? r.id ?? pickTitle(r)).toLowerCase();
      if (!key || seen.has(key)) continue;
      const date = pickDate(r);
      if (!ok(date, beforeDate)) continue;
      seen.add(key);
      out.push(norm({ title: pickTitle(r), url: pickUrl(r), date, text: pickText(r) }, `${tag}:${defs[i].name}`));
    }
  }
  return out.slice(0, limit * 4);
}

// ─── NEWS: every news provider in the repo ────────────────────────────
const NEWS: ProviderDef[] = [
  P('bing', '../providers/news-rss-search', 'searchBingNews'),
  P('apitube', '../providers/apitube-provider', 'searchAPITube'),
  P('newsdata', '../providers/newsdata-provider', 'searchNewsData'),
  P('newsapi', '../providers/news-scout-providers', 'searchNewsAPI'),
  P('mediastack', '../providers/news-scout-providers', 'searchMediaStack'),
  P('thenewsapi', '../providers/news-scout-providers', 'searchTheNewsAPI'),
  P('gnews', '../providers/news-scout-providers', 'searchGNews'),
  P('eventregistry', '../providers/news-scout-providers', 'searchEventRegistry'),
  P('gdelt', '../providers/news-scout-providers', 'searchGDELTNews'),
  P('independent', '../providers/independent-media-provider', 'searchIndependentMedia'),
  P('gdelt-independent', '../providers/independent-media-provider', 'searchGDELTIndependent'),
  P('tavily-news', '../providers/tavily-provider', 'searchTavilyNews'),
  P('google-books', '../providers/google-books-provider', 'searchGoogleBooks'),
];
export const news: Tool = (input) => cascade(NEWS, 'news', input);

// ─── WEB: general web search ──────────────────────────────────────────
const WEB: ProviderDef[] = [
  P('exa', '../providers/exa-provider', 'searchExa'),
  P('tavily', '../providers/tavily-provider', 'searchTavily'),
  P('jina', '../providers/jina-search', 'searchJina'),
  P('searxng', '../providers/searxng', 'searchSearxng'),
  P('linkup', '../providers/linkup-sdk', 'searchLinkUp'),
];
export const web: Tool = async (input) => {
  const r = await cascade(WEB, 'web', input);
  return r.length ? r : news(input); // unkeyed web providers → news channel
};

// ─── SCHOLAR: every academic client (mechanisms, base rates) ──────────
const SCHOLAR: ProviderDef[] = [
  P('europepmc', '../providers/europepmc', 'searchEuropePMC'),
  P('crossref', '../providers/crossref', 'searchCrossref'),
  P('arxiv', '../providers/arxiv', 'searchArxiv'),
  P('hal', '../providers/hal', 'searchHAL'),
  P('doaj', '../providers/doaj', 'searchDOAJ'),
  P('pubmed', '../providers/pubmed', 'searchPubMed'),
  P('openaire', '../providers/openaire', 'searchOpenAIRE'),
  P('repec', '../providers/repec', 'searchRePEc'),
  P('philpapers', '../providers/philpapers', 'searchPhilPapers'),
  P('ssrn', '../providers/ssrn', 'searchSSRN'),
  P('eric', '../providers/eric', 'searchERIC'),
  P('dblp', '../providers/dblp', 'searchDBLP'),
  P('isidore', '../providers/isidore', 'searchISIDORE'),
  P('persee', '../providers/persee', 'searchPersee'),
  P('nber', '../providers/nber', 'searchNBER'),
  P('plos', '../providers/open-access-providers', 'searchPLOS'),
  P('datacite', '../providers/datacite-provider', 'searchDataCite'),
  P('osti', '../providers/osti-provider', 'searchOSTI'),
  P('springer', '../providers/springer-provider', 'searchSpringer'),
  P('thesesfr', '../providers/thesesfr', 'searchThesesFr'),
  P('zbmath', '../providers/zbmath', 'searchZbMath'),
  P('zenodo', '../providers/zenodo', 'searchZenodo'),
  P('dimensions', '../providers/dimensions-provider', 'searchDimensions'),
  P('lens', '../providers/lens-provider', 'searchLens'),
  P('openreview', '../providers/institutional/academic/openreview', 'searchOpenReview'),
  P('biorxiv', '../providers/institutional/academic/biorxiv', 'searchBioRxiv'),
  P('mit-dspace', '../providers/institutional/academic/mit-dspace', 'searchMITDSpace'),
  P('harvard-dash', '../providers/institutional/academic/harvard-dash', 'searchHarvardDASH'),
  P('osf', '../providers/preprints/osf', 'searchOSF'),
  P('preprints-org', '../providers/preprints/preprints-org', 'searchPreprintsOrg'),
  P('chemrxiv', '../providers/preprints/chemrxiv', 'searchChemRxiv'),
  P('scielo', '../providers/foreign/scielo', 'searchSciELO'),
  P('cyberleninka', '../providers/foreign/cyberleninka', 'searchCyberLeninka'),
  P('jstage', '../providers/foreign/jstage', 'searchJStage'),
  P('ajol', '../providers/global-south/ajol', 'searchAJOL'),
  P('dialnet', '../providers/global-south/dialnet', 'searchDialnet'),
  P('political-science', '../providers/political-science', 'searchPoliticalScience'),
  P('sociology', '../providers/sociology', 'searchSociology'),
  P('psychology', '../providers/psychology', 'searchPsychology'),
  P('history', '../providers/history', 'searchHistory'),
  P('geography', '../providers/geography', 'searchGeography'),
  P('business', '../providers/business', 'searchBusiness'),
  P('biology', '../providers/biology', 'searchBiology'),
  P('chemistry', '../providers/chemistry', 'searchChemistry'),
  P('hf-papers', '../providers/hf-papers-provider', 'searchHuggingFacePapers'),
  // rate-limited pools last — they fail fast via their own breakers
  P('openalex', '../providers/openalex', 'searchOpenAlex'),
  P('semanticscholar', '../providers/semantic-scholar-api', 'searchSemanticScholarGraph'),
  P('core', '../providers/core', 'searchCORE'),
  P('base', '../providers/base', 'searchBase'),
];
export const scholar: Tool = (input) => cascade(SCHOLAR, 'scholar', input);

// ─── DATA: statistics, official sources, datasets ─────────────────────
const DATA: ProviderDef[] = [
  P('fred', '../providers/institutional/economics/fred', 'searchFRED'),
  P('ecb', '../providers/macro/ecb-api', 'searchECB'),
  P('eurostat', '../providers/macro/eurostat-api', 'searchEurostat'),
  P('insee', '../providers/macro/insee-api', 'searchINSEE'),
  P('worldbank-data', '../providers/worldbank-data', 'searchWorldBankData'),
  P('imf', '../providers/institutional/economic/imf', 'searchIMF'),
  P('oecd', '../providers/institutional/economic/oecd', 'searchOECD'),
  P('bis', '../providers/institutional/economic/bis', 'searchBIS'),
  P('fao', '../providers/fao', 'searchFAO'),
  P('melodi', '../providers/melodi', 'searchMelodi'),
  P('data-europa', '../providers/data-europa-provider', 'searchDataEuropa'),
  P('ilostat', '../providers/stats-data', 'searchILOSTAT'),
  P('owid', '../providers/stats-data', 'searchOWID'),
  P('ucdp', '../providers/stats-data', 'searchUCDP'),
  P('comtrade', '../providers/stats-keys', 'searchComtrade'),
  P('bls', '../providers/stats-keys', 'searchBLS'),
  P('census', '../providers/stats-keys', 'searchCensus'),
  P('acled', '../providers/stats-keys', 'searchACLED'),
  P('unhcr', '../providers/stats-keys', 'searchUNHCR'),
  P('hdx', '../providers/stats-keys', 'searchHDX'),
  P('fts', '../providers/stats-keys', 'searchFTS'),
  P('reliefweb', '../providers/stats-keys', 'searchReliefWeb'),
  P('estatjp', '../providers/stats-keys', 'searchEStatJP'),
  P('kosis', '../providers/stats-keys', 'searchKOSIS'),
  P('datacommons', '../providers/stats-keys', 'searchDataCommons'),
  P('openmeteo', '../providers/stats-keys', 'searchOpenMeteo'),
  P('ember', '../providers/stats-keys', 'searchEmber'),
  P('unsdg', '../providers/stats-keys', 'searchUNSDG'),
  P('gleif', '../providers/stats-keys', 'searchGLEIF'),
  P('eia', '../providers/stats-keys', 'searchEIA'),
  P('ons', '../providers/stats-keys', 'searchONS'),
  P('ibge', '../providers/stats-keys', 'searchIBGE'),
  P('vdem', '../providers/stats-keys', 'searchVdem'),
  P('who-gho', '../providers/who-gho', 'searchWHOGHO'),
  P('unodc', '../providers/unodc', 'searchUNODC'),
  P('openfda', '../providers/stats-keys', 'searchOpenFDA'),
  P('congress', '../providers/stats-keys', 'searchCongress'),
  P('wikidata', '../providers/stats-keys', 'searchWikidata'),
  P('wikipedia', '../providers/stats-keys', 'searchWikipedia'),
  P('federal-register', '../providers/open-access-providers', 'searchFederalRegister'),
  P('sec-edgar', '../providers/open-access-providers', 'searchSECEdgar'),
  P('worldbank-docs', '../providers/open-access-providers', 'searchWorldBankDocs'),
  P('cordis', '../providers/open-access-providers', 'searchCORDIS'),
  P('overton', '../providers/overton', 'searchOverton'),
];
/** Direct FRED fetch for a known series id — the question's resolution
 *  series is part of the question itself, not leakage. Returns the same
 *  evidence shape as the macro extractor, with base rates attached. */
async function fetchFredDirect(seriesId: string, query: string, beforeDate?: string): Promise<Evidence[]> {
  const apiKey = process.env.FRED_API_KEY;
  if (!apiKey) return [];
  try {
    const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${encodeURIComponent(seriesId)}&api_key=${apiKey}&file_type=json&sort_order=asc`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return [];
    const data: any = await res.json();
    const pts = (data?.observations ?? [])
      .map((o: any) => ({ t: String(o.date ?? ''), v: parseFloat(String(o.value)) }))
      .filter((p: any) => p.t && Number.isFinite(p.v));
    if (pts.length < 3) return [];
    // Leakage guard: drop observations at/after the cutoff.
    const usable = beforeDate ? pts.filter((p: any) => p.t < beforeDate) : pts;
    if (usable.length < 3) return [];
    const vs = usable.map((p: any) => p.v);
    const latest = vs[vs.length - 1];
    const latestDate = usable[usable.length - 1].t;
    let text = `${seriesId}: latest=${latest} as of ${latestDate} (n=${vs.length})`;
    // Direction base rate (increase questions dominate the fred failures).
    const qUp = /increas|rise|higher|grow|up\b|gain/i.test(query);
    const qDown = /decreas|fall|lower|drop|down\b|declin|lose/i.test(query);
    if ((qUp || qDown) && vs.length >= 24) {
      const ups = vs.slice(1).filter((v: number, i: number) => v > vs[i]).length;
      const stepFreq = ups / (vs.length - 1);
      const k = Math.max(2, Math.floor(vs.length / 8));
      const wUps = vs.slice(k).filter((v: number, i: number) => v > vs[i]).length;
      const winFreq = wUps / (vs.length - k);
      const tail = vs.slice(-13);
      const recentUps = tail.length > 1 ? tail.slice(1).filter((v: number, i: number) => v > tail[i]).length / (tail.length - 1) : null;
      text += ` | increase base rate: ${(stepFreq * 100).toFixed(0)}% of consecutive periods, ${(winFreq * 100).toFixed(0)}% over ${k}-period windows`
        + (recentUps != null ? ` | recent momentum: ${(recentUps * 100).toFixed(0)}% of last 12 moves up` : '');
    }
    return [norm({ title: `FRED series ${seriesId}`, url: `https://fred.stlouisfed.org/series/${seriesId}`, date: latestDate, text }, 'data:macro')];
  } catch {
    return [];
  }
}

/** Direct DBnomics fetch — ids look like ECB_EXR_D.E02.FIM.NN00.A which
 *  splits to provider ECB / dataset EXR / series D.E02.FIM.NN00.A. */
async function fetchDbnomicsDirect(key: string, query: string, beforeDate?: string): Promise<Evidence[]> {
  const parts = key.split(/_(.+)/); // [provider, rest]
  if (parts.length < 2) return [];
  const provider = parts[0];
  const rest = parts[1].split(/_(.+)/);
  if (rest.length < 2) return [];
  const [dataset, series] = rest;
  try {
    const url = `https://api.db.nomics.world/v22/series/${encodeURIComponent(provider)}/${encodeURIComponent(dataset)}/${encodeURIComponent(series)}?observations=1`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return [];
    const data: any = await res.json();
    const doc = data?.series?.docs?.[0];
    if (!doc) return [];
    const periods: string[] = doc.period ?? [];
    const values: any[] = doc.value ?? [];
    const pts = periods.map((t, i) => ({ t: String(t), v: parseFloat(String(values[i])) }))
      .filter(p => p.t && Number.isFinite(p.v));
    if (pts.length < 3) return [];
    const usable = beforeDate ? pts.filter(p => p.t < beforeDate) : pts;
    if (usable.length < 3) return [];
    const vs = usable.map(p => p.v);
    const latest = vs[vs.length - 1];
    const latestDate = usable[usable.length - 1].t;
    const name = String(doc.series_name ?? series).slice(0, 120);
    let text = `${name}: latest=${latest} as of ${latestDate} (n=${vs.length})`;
    const qUp = /increas|rise|higher|grow|up\b|gain/i.test(query);
    const qDown = /decreas|fall|lower|drop|down\b|declin|lose/i.test(query);
    if ((qUp || qDown) && vs.length >= 24) {
      const ups = vs.slice(1).filter((v: number, i: number) => v > vs[i]).length;
      const stepFreq = ups / (vs.length - 1);
      const tail = vs.slice(-13);
      const recentUps = tail.length > 1 ? tail.slice(1).filter((v: number, i: number) => v > tail[i]).length / (tail.length - 1) : null;
      text += ` | increase base rate: ${(stepFreq * 100).toFixed(0)}% of consecutive periods`
        + (recentUps != null ? ` | recent momentum: ${(recentUps * 100).toFixed(0)}% of last 12 moves up` : '');
    }
    return [norm({ title: `DBnomics ${provider}/${dataset} — ${name}`, url: `https://db.nomics.world/${provider}/${dataset}/${series}`, date: latestDate, text }, 'data:macro')];
  } catch {
    return [];
  }
}

export const data: Tool = async (input) => {
  // Macro series extraction stays first (structured series, not docs)…
  const out: Evidence[] = [];
  // Exact resolution series when the question carries one (bench ids and
  // any production question naming its FRED series).
  if (input.seriesKey) {
    out.push(...input.seriesKey.startsWith('dbn:')
      ? await fetchDbnomicsDirect(input.seriesKey.slice(4), input.query, input.beforeDate)
      : await fetchFredDirect(input.seriesKey, input.query, input.beforeDate));
  }
  try {
    const { fetchMacroSeries } = await import('../agent/macro-series');
    const r = await fetchMacroSeries(input.query);
    // Threshold questions ("will X exceed/remain above N?") get a real
    // historical base rate computed from the series' own points.
    const thAbove = /(?:above|over|exceed|greater than|more than|at least|surpass)\s*\$?\s*(\d+(?:[.,]\d+)?)/i.exec(input.query);
    const thBelow = /(?:below|under|less than|fewer than|at most)\s*\$?\s*(\d+(?:[.,]\d+)?)/i.exec(input.query);
    // Direction questions ("will X have increased / be higher?") — the
    // dominant failure mode at the v4 run (fred brier 0.35): frequency of
    // increases over consecutive periods + over longer windows.
    const qUp = /increas|rise|higher|grow|up\b|gain/i.test(input.query);
    const qDown = /decreas|fall|lower|drop|down\b|declin|lose/i.test(input.query);
    for (const s of ((r as any)?.series ?? []).slice(0, 6)) {
      const pts = s.points ?? [];
      const date = pts.length ? String(pts[pts.length - 1].t) : null;
      let baseRate = '';
      for (const [dir, m] of [['above', thAbove], ['below', thBelow]] as const) {
        if (!m || pts.length < 10) continue;
        const th = parseFloat(m[1].replace(',', '.'));
        const share = pts.filter((p: any) => dir === 'above' ? p.v > th : p.v < th).length / pts.length;
        baseRate += ` | historical frequency ${dir} ${th}: ${(share * 100).toFixed(1)}% of ${pts.length} obs`;
      }
      if ((qUp || qDown) && pts.length >= 24) {
        const vs = pts.map((p: any) => p.v).filter((v: any) => Number.isFinite(v));
        const ups = vs.slice(1).filter((v: number, i: number) => v > vs[i]).length;
        const stepFreq = ups / (vs.length - 1);
        // Longer-window frequency (~1/8 of the series) — closer to the
        // horizon these questions ask about.
        const k = Math.max(2, Math.floor(vs.length / 8));
        const wUps = vs.slice(k).filter((v: number, i: number) => v > vs[i]).length;
        const winFreq = wUps / (vs.length - k);
        // Recent momentum: share of increases among the last 12 moves.
        const tail = vs.slice(-13);
        const recentUps = tail.length > 1 ? tail.slice(1).filter((v: number, i: number) => v > tail[i]).length / (tail.length - 1) : null;
        baseRate += ` | increase base rate: ${(stepFreq * 100).toFixed(0)}% of consecutive periods, ${(winFreq * 100).toFixed(0)}% over ${k}-period windows`
          + (recentUps != null ? ` | recent momentum: ${(recentUps * 100).toFixed(0)}% of last 12 moves up` : '');
      }
      if (ok(date, input.beforeDate)) out.push(norm({
        title: s.label ?? input.query,
        url: s.url ?? null, date,
        text: `${s.label ?? 'series'}: latest=${s.latest ?? '?'} ${s.unit ?? ''} trend=${s.trend ?? '?'}${s.changePct != null ? ` change=${s.changePct.toFixed(1)}%` : ''} n=${pts.length}${baseRate}`,
      }, 'data:macro'));
    }
  } catch { /* series extractor optional */ }
  return out.concat(await cascade(DATA, 'data', input));
};

// ─── MARKETS: live odds (skipped in backtest — live odds leak) ─────────
export const markets: Tool = async ({ query, beforeDate }) => {
  if (beforeDate && beforeDate < new Date().toISOString().slice(0, 10)) return [];
  try {
    const { fetchPredictionMarketData } = await import('../agent/prediction-markets');
    const r: any = await fetchPredictionMarketData(query);
    const out: Evidence[] = (r?.predictions ?? []).slice(0, 8).map((p: any) => norm({
      title: p.marketQuestion ?? p.title ?? query,
      url: p.url ?? null,
      date: null,
      text: `${p.source ?? 'market'} odds: ${Math.round((p.probability ?? p.price ?? 0) * 100)}% (vol ${Math.round(p.volume ?? 0)})`,
    }, 'markets'));
    // The market-implied aggregate is the single most valuable datum.
    if (r?.avgProbability != null) out.unshift(norm({
      title: `Market-implied aggregate: ${query}`.slice(0, 200), url: null, date: null,
      text: `Weighted market probability: ${Math.round(r.avgProbability * 100)}% across ${r.predictions?.length ?? 0} markets`,
    }, 'markets:aggregate'));
    return out;
  } catch {
    return [];
  }
};

// ─── READ: fetch one page/PDF in full ─────────────────────────────────
export const read: Tool = async ({ query }) => {
  try {
    const res = await fetch(query, { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'NomosX Research Bot' } });
    if (!res.ok) return [];
    const html = await res.text();
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return [norm({ title: query.slice(0, 100), url: query, date: null, text: text.slice(0, 4000) }, 'read')];
  } catch {
    return [];
  }
};

// ─── SIMILAR_QUESTIONS: resolved analogues for the outside view ──────
// Keyword-overlap search over the resolved-question bank (ForecastBench/
// Metaculus etc). Leakage control: a question only counts if it RESOLVED
// before `beforeDate` — its outcome was knowable at forecast time.
let bankCache: any[] | null = null;
function questionBank(): any[] {
  if (bankCache) return bankCache;
  try {
    // Read at runtime with fs, NOT require(): a require() of a cwd-resolved
    // path is traced by Turbopack at build time and fails the Next build
    // ("server relative imports are not implemented yet"). The path comes
    // from an env override so the bundler cannot treat it as a static import.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    const rel = process.env.NOMOSX_QUESTION_BANK_PATH || ['eval', 'backtest', 'questions.json'].join('/');
    const bank = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8'));
    bankCache = bank.questions ?? [];
  } catch { bankCache = []; }
  return bankCache ?? [];
}

const STOP = new Set('the a an of in to will be by on for and or is it at as from that this with before after what which who how much many does do'.split(' '));

export const similar_questions: Tool = async ({ query, beforeDate, limit }) => {
  const terms = query.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w));
  if (!terms.length) return [];
  const cutoff = beforeDate ?? new Date().toISOString().slice(0, 10);
  const scored = questionBank()
    .filter(q => q.resolutionDate && q.resolutionDate < cutoff && q.question !== query)
    .map(q => {
      const qw = new Set(String(q.question).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/));
      const hits = terms.filter(t => qw.has(t)).length;
      return { q, hits };
    })
    .filter(x => x.hits >= 2)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit ?? 5);
  return scored.map(({ q }) => norm({
    title: `Similar resolved: ${q.question}`.slice(0, 200),
    url: q.url ?? null,
    date: q.resolutionDate,
    text: `RESOLVED ${q.resolvedTo === 1 || q.resolvedTo === 'yes' ? 'YES' : 'NO'} on ${q.resolutionDate} — ${q.question}${q.background ? ' | ' + String(q.background).slice(0, 200) : ''}`,
  }, 'similar_questions'));
};

export const TOOLS: Record<string, Tool> = { news, web, scholar, data, markets, read, similar_questions };
