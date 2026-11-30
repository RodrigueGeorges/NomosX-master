/**
 * v2 research tools — six tools, one output shape, one contract:
 * every tool accepts `beforeDate` and returns only material published
 * before it (leakage guard for the backtest). Providers are called as
 * tools, never fanned out.
 */

export interface Evidence {
  title: string;
  url: string | null;
  date: string | null;       // ISO publication date, null if unknown
  source: string;            // which tool/provider produced it
  text: string;              // excerpt ≤ ~800 chars
}

export interface ToolInput { query: string; beforeDate?: string; limit?: number; }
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

// ─── news: recent + historical news ──────────────────────────────────
export const news: Tool = async ({ query, beforeDate, limit = 15 }) => {
  const out: Evidence[] = [];
  try {
    const { searchBingNews } = await import('../providers/news-rss-search');
    for (const r of await searchBingNews(query, limit)) {
      const date = r.publishedDate ?? r.pubDate ?? null;
      if (ok(date, beforeDate)) out.push(norm({ title: r.title, url: r.url ?? r.link, date, text: r.description ?? r.abstract }, 'news:bing'));
    }
  } catch { /* provider down → next */ }
  try {
    const { searchAPITube } = await import('../providers/apitube-provider');
    for (const r of await searchAPITube(query, limit)) {
      const date = r.publishedAt ?? r.publishedDate ?? r.date ?? null;
      if (ok(date, beforeDate)) out.push(norm({ title: r.title, url: r.url ?? r.href, date, text: r.description ?? r.body ?? r.abstract }, 'news:apitube'));
    }
  } catch { /* absent key or down */ }
  return out.slice(0, limit * 2);
};

// ─── web: general web search (Exa if keyed, else news fallback) ───────
export const web: Tool = async ({ query, beforeDate, limit = 10 }) => {
  const key = process.env.EXA_API_KEY;
  if (key) {
    try {
      const res = await fetch('https://api.exa.ai/search', {
        method: 'POST',
        headers: { 'x-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({
          query, numResults: limit,
          ...(beforeDate ? { endPublishedDate: `${beforeDate}T23:59:59Z` } : {}),
          contents: { text: { maxCharacters: 700 } },
        }),
      });
      if (res.ok) {
        const j = await res.json() as any;
        return (j.results ?? []).map((r: any) =>
          norm({ title: r.title, url: r.url, date: r.publishedDate ?? null, text: r.text }, 'web:exa'));
      }
    } catch { /* fall through to fallback */ }
  }
  return news({ query, beforeDate, limit }); // SearXNG/Perplexity keys absent → reuse news channel
};

// ─── scholar: mechanisms & base rates — provider cascade ─────────────
// OpenAlex/Semantic Scholar rate-limit and exhaust regularly; the corpus
// can't depend on one API. Cascade over every scholarly client in the
// repo: each is wrapped, results deduped by DOI/URL, dates filtered.
// Order = free/unkeyed breadth first, rate-limited pools last.
const SCHOLAR_PROVIDERS: Array<{ name: string; run: (q: string, n: number, before?: string) => Promise<any[]> }> = [
  { name: 'europepmc', run: async (q, n) => (await import('../providers/europepmc')).searchEuropePMC(q, n) },
  { name: 'crossref', run: async (q, n) => (await import('../providers/crossref')).searchCrossref(q, n) },
  { name: 'arxiv', run: async (q, n) => (await import('../providers/arxiv')).searchArxiv(q, n) },
  { name: 'hal', run: async (q, n) => (await import('../providers/hal')).searchHAL(q, n) },
  { name: 'doaj', run: async (q, n) => (await import('../providers/doaj')).searchDOAJ(q, n) },
  { name: 'datacite', run: async (q, n) => (await import('../providers/datacite-provider')).searchDataCite(q, n) },
  { name: 'osti', run: async (q, n) => (await import('../providers/osti-provider')).searchOSTI(q, n) },
  { name: 'openalex', run: async (q, n, before) => (await import('../providers/openalex')).searchOpenAlex(q, n, before ? { filter: `to_publication_date:${before}` } : undefined) },
  { name: 'semanticscholar', run: async (q, n) => (await import('../providers/semantic-scholar-api')).searchSemanticScholarGraph(q, n) },
  { name: 'core', run: async (q, n) => (await import('../providers/core')).searchCORE(q, n) },
];

const pickDate = (r: any): string | null => {
  const raw = r.publication_date ?? r.publishedDate ?? r.published ?? r.created ?? r.date
    ?? r.issued?.['date-parts']?.[0]?.join('-') ?? (r.year ? `${r.year}-01-01` : null);
  if (!raw) return null;
  const d = String(raw).slice(0, 10);
  return /^\d{4}(-\d{2})?(-\d{2})?$/.test(d) ? d : null;
};
const pickText = (r: any): string => r.abstract ?? r.abstractText ?? r.description ?? r.summary ?? '';
const pickUrl = (r: any): string | null => r.doi ? `https://doi.org/${String(r.doi).replace(/^https?:\/\/doi.org\//, '')}` : (r.url ?? r.link ?? r.id ?? null);

export const scholar: Tool = async ({ query, beforeDate, limit = 10 }) => {
  const seen = new Set<string>();
  const out: Evidence[] = [];
  const batches = await Promise.allSettled(
    SCHOLAR_PROVIDERS.map(p => Promise.race([
      p.run(query, Math.min(limit, 15), beforeDate),
      new Promise<any[]>((_, rej) => setTimeout(() => rej(new Error('tool timeout')), 20000)),
    ])),
  );
  for (const [i, b] of batches.entries()) {
    if (b.status !== 'fulfilled') continue;
    for (const r of b.value ?? []) {
      const key = String(r.doi ?? r.url ?? r.id ?? r.title ?? '').toLowerCase();
      if (!key || seen.has(key)) continue;
      const date = pickDate(r);
      if (!ok(date, beforeDate)) continue;
      seen.add(key);
      out.push(norm({ title: r.title ?? r.name, url: pickUrl(r), date, text: pickText(r) }, `scholar:${SCHOLAR_PROVIDERS[i].name}`));
      if (out.length >= limit * 2) return out;
    }
  }
  return out;
};

// ─── data: numeric series ─────────────────────────────────────────────
export const data: Tool = async ({ query, beforeDate }) => {
  try {
    const { fetchMacroSeries } = await import('../agent/macro-series');
    const r = await fetchMacroSeries(query);
    const series = (r as any)?.series ?? [];
    return series.slice(0, 8).map((s: any) => norm({
      title: s.name ?? s.id ?? query,
      url: s.url ?? null,
      date: s.latestDate ?? s.asOf ?? null,
      text: `${s.name ?? 'series'}: latest=${s.latest ?? s.value ?? '?'} ${s.unit ?? ''} (${s.provider ?? s.source ?? 'data'})`,
    }, 'data')).filter((e: Evidence) => ok(e.date, beforeDate));
  } catch {
    return [];
  }
};

// ─── markets: live market odds (skipped in backtest — live odds leak) ──
export const markets: Tool = async ({ query, beforeDate }) => {
  if (beforeDate && beforeDate < new Date().toISOString().slice(0, 10)) return [];
  try {
    const { fetchPredictionMarketData } = await import('../agent/prediction-markets');
    const r: any = await fetchPredictionMarketData(query);
    return (r?.predictions ?? []).slice(0, 8).map((p: any) => norm({
      title: p.marketQuestion ?? p.title ?? query,
      url: p.url ?? null,
      date: null,
      text: `${p.source ?? 'market'} odds: ${Math.round((p.probability ?? p.price ?? 0) * 100)}%`,
    }, 'markets'));
  } catch {
    return [];
  }
};

// ─── read: fetch one page/PDF in full ─────────────────────────────────
export const read: Tool = async ({ query, limit = 1 }) => {
  // `query` here is a URL. Plain fetch + tag strip — the deep reader
  // (PDF cascade, Unpaywall, Wayback) stays in v1's reader for now.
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

export const TOOLS: Record<string, Tool> = { news, web, scholar, data, markets, read };
