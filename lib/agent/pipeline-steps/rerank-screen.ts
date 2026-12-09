/**
 * Cross-encoder relevance pass (P0 étape 1) — scores EVERY candidate with
 * bge-reranker-v2-m3, thresholds by split-conformal calibration, and sends
 * only the gray zone to a bounded LLM second opinion (editor_in_chief, 600
 * chars of abstract). Missing index in the LLM verdict = NOT retained.
 *
 * Mode fermé: reranker unavailable AND LLM opinion failed → callers drop the
 * whole unverified corpus — insufficient evidence refuses the run downstream,
 * never a silent bypass.
 */

import { rerankAll } from '../reranker';
import { activeRerankThreshold } from '../conformal';

/** Gray-zone half-width around the threshold: inside → LLM second opinion. */
export const GRAY_ZONE_DELTA = Number(process.env.NOMOSX_RERANK_GRAY_DELTA ?? 0.15);

export interface RerankScreenResult {
  keepIds: Set<string>;
  dropIds: Set<string>;
  stats: {
    model: string;
    threshold: number;
    thresholdSource: string;
    scored: number;
    autoKept: number;
    autoDropped: number;
    grayZone: number;
    grayKeptByLlm: number;
    rerankElapsedMs: number;
    unavailable?: boolean;
    llmFailed?: boolean;
    llmCostUsd?: number;
  };
}

function docText(s: any): string {
  return `${(s.title || '').slice(0, 200)}\n${(s.abstract || '').replace(/\s+/g, ' ')}`.trim();
}

export async function rerankRelevancePass(opts: {
  query: string;
  candidates: any[];
  addCost?: (usd: number | undefined, step: string) => void;
  fetchImpl?: typeof fetch;
  /** injected for tests — default real LLM gray-zone opinion */
  llmOpinion?: (query: string, batch: any[]) => Promise<Set<number> | null>;
}): Promise<RerankScreenResult | null> {
  const { query, candidates } = opts;
  if (candidates.length === 0) return null;

  const docs = candidates.map(docText);
  const ranked = await rerankAll(query, docs, { fetchImpl: opts.fetchImpl });
  const { threshold, source } = activeRerankThreshold();

  if (!ranked) {
    return {
      keepIds: new Set(), dropIds: new Set(),
      stats: { model: 'BAAI/bge-reranker-v2-m3', threshold, thresholdSource: source, scored: 0, autoKept: 0, autoDropped: 0, grayZone: 0, grayKeptByLlm: 0, rerankElapsedMs: 0, unavailable: true },
    };
  }

  const keepIds = new Set<string>();
  const dropIds = new Set<string>();
  const grayIdx: number[] = [];
  let autoKept = 0, autoDropped = 0;
  candidates.forEach((s: any, i: number) => {
    const sc = ranked.scores[i];
    if (sc >= threshold + GRAY_ZONE_DELTA) { keepIds.add(s.id); autoKept++; }
    else if (sc < threshold - GRAY_ZONE_DELTA) { dropIds.add(s.id); autoDropped++; }
    else grayIdx.push(i);
  });

  // Gray zone — bounded LLM second opinion (spec: editor_in_chief, 600 chars).
  let grayKept = 0, llmCost: number | undefined, llmFailed = false;
  if (grayIdx.length > 0) {
    const batch = grayIdx.map((i) => candidates[i]);
    const opinion = opts.llmOpinion ?? defaultLlmOpinion;
    // opinion returns the batch-local indexes the LLM retains
    const keptLocal = await opinion(query, batch);
    if (keptLocal === null) {
      // LLM failed — gray zone fails closed: not retained
      llmFailed = true;
    } else {
      const keptGlobal = new Set<number>();
      keptLocal.forEach((local) => { if (local >= 0 && local < batch.length) keptGlobal.add(grayIdx[local]); });
      grayIdx.forEach((gi) => {
        const s = candidates[gi];
        if (keptGlobal.has(gi)) { keepIds.add(s.id); grayKept++; }
        else dropIds.add(s.id);
      });
    }
  }

  return {
    keepIds, dropIds,
    stats: {
      model: ranked.model, threshold, thresholdSource: source,
      scored: candidates.length, autoKept, autoDropped,
      grayZone: grayIdx.length, grayKeptByLlm: grayKept,
      rerankElapsedMs: ranked.elapsedMs, llmFailed, llmCostUsd: llmCost,
    },
  };
}

/** Default gray-zone opinion — editor_in_chief per spec, 600 chars of abstract,
 *  missing index = not retained (closed). Returns batch-local kept indexes, null on failure. */
async function defaultLlmOpinion(query: string, batch: any[]): Promise<Set<number> | null> {
  try {
    const { callLLM } = await import('../../llm/unified-llm');
    const { parseJson } = await import('../json-utils');
    const listing = batch
      .map((s: any, i: number) => `${i}: ${(s.title || 'untitled').slice(0, 120)} — ${(s.abstract || '').replace(/\s+/g, ' ').slice(0, 600)}`)
      .join('\n');
    const rel = await callLLM({
      messages: [
        { role: 'system', content: 'You are a research librarian. Score topical relevance precisely. Output JSON only.' },
        { role: 'user', content: `RESEARCH QUESTION: "${query}"\n\nFor each numbered source decide if it is topically relevant enough to be citable evidence for the question.\nReturn {"relevant":[0,3,...]} listing ONLY the indexes you retain. Every index 0-${batch.length - 1} you omit counts as NOT retained.\n\n${listing}` },
      ],
      temperature: 0,
      jsonMode: true,
      maxTokens: 800,
      enableCache: true,
      task: 'editor_in_chief',
    });
    const parsed = parseJson<{ relevant?: number[] }>(rel.content);
    if (!parsed || !Array.isArray(parsed.relevant)) return null;
    return new Set(parsed.relevant.filter((n) => Number.isInteger(n)));
  } catch {
    return null;
  }
}
