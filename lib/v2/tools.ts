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

// ─── scholar: mechanisms & base rates, on demand only ────────────────
export const scholar: Tool = async ({ query, beforeDate, limit = 10 }) => {
  const out: Evidence[] = [];
  try {
    const { searchOpenAlex } = await import('../providers/openalex');
    const filter = beforeDate ? `to_publication_date:${beforeDate}` : undefined;
    for (const r of await searchOpenAlex(query, limit, filter ? { filter } : undefined)) {
      const date = r.publication_date ?? (r.year ? `${r.year}-01-01` : null);
      if (ok(date, beforeDate)) out.push(norm({ title: r.title, url: r.doi ?? r.url ?? r.id, date, text: r.abstract }, 'scholar:openalex'));
    }
  } catch { /* breaker tripped → empty */ }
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
