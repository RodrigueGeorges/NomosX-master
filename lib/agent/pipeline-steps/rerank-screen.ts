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

/** Gray-zone half-width above the threshold: [floor, threshold + delta] → LLM second opinion. */
export const GRAY_ZONE_DELTA = Number(process.env.NOMOSX_RERANK_GRAY_DELTA ?? 0.15);

/**
 * "Unrelated" floor: below it a source is auto-dropped, never sent to the LLM.
 * A cross-encoder gives scores this low only to pairs with no topical relation
 * (e.g. lactate-lactylation vs. a sanctions question). It is NOT a precision
 * threshold — the conformal threshold decides relevance; the floor only stops
 * clearly unrelated pairs from reaching the gray-zone LLM. Without it the
 * cold-start zone [threshold − delta, …] started below 0 and NOTHING was ever
 * auto-dropped (sigmoid scores are ≥ 0).
 */
export const UNRELATED_FLOOR = Number(process.env.NOMOSX_RERANK_FLOOR ?? 0.02);

/** Max sources sent to the gray-zone LLM in one call; the overflow (lowest scores) is dropped, never kept. */
export const GRAY_ZONE_MAX = Number(process.env.NOMOSX_RERANK_GRAY_MAX ?? 40);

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
    grayOverflowDropped?: number;
    floor?: number;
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
    const lower = Math.max(UNRELATED_FLOOR, threshold - GRAY_ZONE_DELTA);
    if (!Number.isFinite(sc)) { dropIds.add(s.id); autoDropped++; }
    else if (sc >= threshold + GRAY_ZONE_DELTA) { keepIds.add(s.id); autoKept++; }
    else if (sc < lower) { dropIds.add(s.id); autoDropped++; }
    else grayIdx.push(i);
  });

  // Bounded gray zone: highest scores go to the LLM, the overflow is dropped (closed).
  let grayOverflow = 0;
  if (grayIdx.length > GRAY_ZONE_MAX) {
    grayIdx.sort((a, b) => ranked.scores[b] - ranked.scores[a]);
    for (const i of grayIdx.splice(GRAY_ZONE_MAX)) { dropIds.add(candidates[i].id); grayOverflow++; }
  }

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
    if (llmFailed) for (const gi of grayIdx) dropIds.add(candidates[gi].id);
  }

  return {
    keepIds, dropIds,
    stats: {
      model: ranked.model, threshold, thresholdSource: source,
      scored: candidates.length, autoKept, autoDropped,
      grayZone: grayIdx.length, grayKeptByLlm: grayKept,
      grayOverflowDropped: grayOverflow, floor: UNRELATED_FLOOR,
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
