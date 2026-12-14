/**
 * Cross-encoder reranker client — BAAI/bge-reranker-v2-m3 (Apache-2.0,
 * commercial use allowed) served by services/embed/server.py `/rerank` on CPU.
 *
 * Contract: scores in [0,1] (sigmoid of the cross-encoder logit). The service
 * answers 503 while loading or when the model failed — callers treat null as
 * UNAVAILABLE and apply the étape-1 mode fermé (no silent bypass).
 */

const RERANK_MAX_PAIRS = 32;
const TIMEOUT_MS = 120_000; // CPU batches are slow; one call covers ≤32 pairs

export interface RerankResult {
  scores: number[];
  model: string;
  elapsedMs: number;
}

export function rerankerBaseUrl(): string {
  return process.env.EMBED_SERVICE_URL || process.env.NOMOSX_EMBED_URL || 'http://127.0.0.1:8090';
}

/** Score (query, document) pairs. Null = reranker unavailable (mode fermé decision upstream). */
export async function rerankPairs(
  query: string,
  documents: string[],
  opts: { fetchImpl?: typeof fetch; baseUrl?: string } = {},
): Promise<RerankResult | null> {
  if (!query.trim() || documents.length === 0) return { scores: [], model: 'BAAI/bge-reranker-v2-m3', elapsedMs: 0 };
  if (documents.length > RERANK_MAX_PAIRS) throw new Error(`rerankPairs: at most ${RERANK_MAX_PAIRS} documents per call`);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const base = (opts.baseUrl ?? rerankerBaseUrl()).replace(/\/$/, '');
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const res = await fetchImpl(`${base}/rerank`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, documents }),
      signal: ctrl.signal,
    } as any);
    clearTimeout(timer);
    if (!res.ok) return null; // 503 loading / failure — mode fermé upstream
    const data = (await res.json()) as { scores?: number[]; model?: string; elapsed_ms?: number };
    if (!Array.isArray(data.scores) || data.scores.length !== documents.length) return null;
    return { scores: data.scores, model: data.model ?? 'BAAI/bge-reranker-v2-m3', elapsedMs: data.elapsed_ms ?? 0 };
  } catch {
    return null;
  }
}

/** Score a query against many documents in bounded parallel batches. Null if ANY batch fails. */
export async function rerankAll(
  query: string,
  documents: string[],
  opts: { fetchImpl?: typeof fetch; baseUrl?: string; concurrency?: number } = {},
): Promise<RerankResult | null> {
  if (documents.length === 0) return { scores: [], model: 'BAAI/bge-reranker-v2-m3', elapsedMs: 0 };
  const chunks: string[][] = [];
  for (let i = 0; i < documents.length; i += RERANK_MAX_PAIRS) chunks.push(documents.slice(i, i + RERANK_MAX_PAIRS));
  const concurrency = opts.concurrency ?? 2;
  const scores: number[] = new Array(documents.length);
  let elapsed = 0;
  let failed = false;
  for (let i = 0; i < chunks.length; i += concurrency) {
    const group = await Promise.all(
      chunks.slice(i, i + concurrency).map((c, gi) => rerankPairs(query, c, opts).then((r) => ({ r, gi }))),
    );
    for (const { r, gi } of group) {
      if (!r) { failed = true; break; }
      elapsed += r.elapsedMs;
      const offset = (i + gi) * RERANK_MAX_PAIRS;
      r.scores.forEach((s, j) => { scores[offset + j] = s; });
    }
    if (failed) return null;
  }
  return { scores, model: 'BAAI/bge-reranker-v2-m3', elapsedMs: elapsed };
}
