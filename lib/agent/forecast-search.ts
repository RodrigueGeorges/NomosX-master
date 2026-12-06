/**
 * Forecast search — the research tool the belief loop was missing.
 *
 * The forecasters used to read a pre-fetched evidence deck only. The 2026
 * forecasting literature is consistent that live search inside the loop is
 * the largest single lever (BLF ablations: belief state ≈ web search; on
 * ForecastBench, gpt-5.5 goes 0.131 → 0.114 Brier with web search). A
 * forecaster may now ask ONE targeted query per iteration (bounded per run);
 * results come back as dated snippets on the next iteration.
 *
 * Cascade over the providers already wired for the scout (Exa → LinkUp →
 * Tavily → SearXNG): the first non-empty answer wins, each call is time-boxed,
 * and every result goes through captureInput so record/replay stays
 * deterministic (a replay never calls a search provider).
 */

import { createHash } from 'node:crypto';
import { captureInput } from './frozen-inputs';

export interface ForecastSnippet {
  title: string;
  snippet: string;
  url: string;
  date?: string;
  provider: string;
}

export type ForecastSearchFn = (query: string) => Promise<ForecastSnippet[]>;

type RawSearcher = { name: string; run: (q: string, limit: number) => Promise<any[]> };

const DEFAULT_LIMIT = 4;
const PER_PROVIDER_TIMEOUT_MS = 20_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout ${ms}ms`)), ms);
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

export function toSnippet(raw: any, provider: string): ForecastSnippet | null {
  const title = String(raw?.title ?? '').trim();
  const snippet = String(raw?.abstract ?? raw?.content ?? raw?.text ?? raw?.snippet ?? raw?.highlights?.[0] ?? '').replace(/\s+/g, ' ').trim();
  const url = String(raw?.url ?? raw?.link ?? raw?.pdfUrl ?? '').trim();
  if (!title && !snippet) return null;
  const dateRaw = raw?.publishedDate ?? raw?.published_date ?? raw?.publishedAt ?? raw?.date ?? raw?.year;
  const date = dateRaw != null && String(dateRaw).trim() ? String(dateRaw).slice(0, 10) : undefined;
  return { title: title.slice(0, 160), snippet: snippet.slice(0, 400), url, date, provider };
}

async function defaultSearchers(): Promise<RawSearcher[]> {
  const out: RawSearcher[] = [];
  try { const m = await import('../providers/exa-provider'); out.push({ name: 'exa', run: (q, n) => m.searchExa(q, n) }); } catch { /* optional */ }
  try { const m = await import('../providers/linkup-sdk'); out.push({ name: 'linkup', run: (q, n) => m.searchLinkUp(q, n) }); } catch { /* optional */ }
  try { const m = await import('../providers/tavily-provider'); out.push({ name: 'tavily', run: (q, n) => m.searchTavily(q, n, { topic: 'news' } as any) }); } catch { /* optional */ }
  try { const m = await import('../providers/searxng'); out.push({ name: 'searxng', run: (q, n) => m.searchSearxng(q, n) }); } catch { /* optional */ }
  return out;
}

/** Run the cascade; never throws — an empty list means "no evidence found". */
export async function cascadeSearch(query: string, searchers: RawSearcher[], limit = DEFAULT_LIMIT): Promise<ForecastSnippet[]> {
  for (const s of searchers) {
    try {
      const raw = await withTimeout(s.run(query, limit + 2), PER_PROVIDER_TIMEOUT_MS);
      const snippets = (Array.isArray(raw) ? raw : [])
        .map(r => toSnippet(r, s.name))
        .filter((x): x is ForecastSnippet => x !== null)
        .slice(0, limit);
      if (snippets.length > 0) return snippets;
    } catch { /* next provider */ }
  }
  return [];
}

export const forecastSearch: ForecastSearchFn = async (query: string) => {
  const q = query.trim().slice(0, 300);
  if (q.length < 4) return [];
  const key = createHash('md5').update(q).digest('hex');
  return captureInput(`forecast:search:${key}`, async () => cascadeSearch(q, await defaultSearchers()));
};

export function formatSnippets(query: string, snippets: ForecastSnippet[]): string {
  if (snippets.length === 0) return `SEARCH RESULTS for "${query}": none found — do not search the same thing again.`;
  return `SEARCH RESULTS for "${query}" (web — weigh by source quality and date; cite as [web-N]):\n`
    + snippets.map((s, i) => `[web-${i + 1}] ${s.date ? `(${s.date}) ` : ''}${s.title} — ${s.snippet}${s.url ? ` <${s.url}>` : ''}`).join('\n');
}
