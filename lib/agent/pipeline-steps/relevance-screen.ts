/**
 * Late-addition relevance screen — shared by rank-enrichment and gap-fill.
 *
 * Sources that enter the corpus AFTER the initial topical screen (enrichment
 * merges, refusal-retry, snowball, blackboard gap requests, post-analyst
 * enrichment, forecast lane) were never scored against the research
 * question. They are the main entry point of off-topic sources.
 *
 * P0 source-integrity (étape 1) — same contract as the main rank pass:
 *  - primary: cross-encoder rerank pass (bge-reranker-v2-m3) over EVERY
 *    candidate, conformal threshold, bounded LLM second opinion on the gray
 *    zone (`rerankRelevancePass`);
 *  - fallback (reranker unavailable): LLM screen over EVERY candidate in
 *    batches of 50 — no cap; an index missing from the verdict = dropped;
 *    tangential (score 1) = dropped (never citable);
 *  - MODE FERMÉ: reranker unavailable AND LLM screen failed → every
 *    candidate is returned in `dropIds` (`failedClosed: true`). The function
 *    no longer returns null on failure: an unverified addition never enters
 *    the corpus silently.
 *
 * `null` is returned only for an empty candidate list (nothing to screen).
 */

export interface RelevanceScreenResult {
  /** Ids that must not reach the reader (off-topic, tangential, unscored, or unverified in mode fermé). */
  dropIds: Set<string>;
  /** Kept for interface compatibility — always empty: tangential sources are dropped, never citable. */
  tangentialIds: Set<string>;
  /** Candidates retained as relevant evidence. */
  correctCount: number;
  coreIds: Set<string>;
  /** How many candidates were judged (all of them). */
  screened: number;
  costUsd?: number;
  /** Which filter decided. */
  method?: 'rerank' | 'llm-fallback' | 'failed-closed';
  /** True when nothing could verify the candidates — all dropped. */
  failedClosed?: boolean;
}

const LLM_BATCH = 50;

function closed(candidates: any[], costUsd?: number): RelevanceScreenResult {
  const dropIds = new Set<string>(candidates.map((s: any) => s?.id).filter(Boolean));
  return { dropIds, tangentialIds: new Set(), coreIds: new Set(), correctCount: 0, screened: candidates.length, costUsd, method: 'failed-closed', failedClosed: true };
}

export async function screenSourcesForRelevance(opts: {
  query: string;
  candidates: any[];
  label: string;
  addCost: (usd: number | undefined, step: string) => void;
  /** Cost ledger label — defaults to RELEVANCE_SCREEN_LATE. */
  costStep?: string;
  /** Injected for tests. */
  rerankPass?: typeof import('./rerank-screen').rerankRelevancePass;
  llmScores?: (query: string, batch: any[]) => Promise<Record<string, number> | null>;
}): Promise<RelevanceScreenResult | null> {
  const { query, candidates, label, addCost } = opts;
  const costStep = opts.costStep ?? 'RELEVANCE_SCREEN_LATE';
  if (candidates.length === 0) return null;

  // ── Primary: cross-encoder rerank pass ──
  try {
    const rerankPass = opts.rerankPass ?? (await import('./rerank-screen')).rerankRelevancePass;
    const rr = await rerankPass({ query, candidates, addCost });
    if (rr && !rr.stats.unavailable) {
      // Anything not explicitly kept is dropped (gray zone failed closed, unscored).
      const dropIds = new Set<string>();
      for (const s of candidates) {
        if (!s?.id) continue;
        if (rr.keepIds.has(s.id)) s.relevanceVerified = true;
        else dropIds.add(s.id);
      }
      return {
        dropIds, tangentialIds: new Set(), coreIds: new Set(rr.keepIds), correctCount: rr.keepIds.size,
        screened: candidates.length, costUsd: rr.stats.llmCostUsd, method: 'rerank',
      };
    }
    console.warn(`${label} RELEVANCE SCREEN: reranker unavailable — LLM fallback over ${candidates.length} candidates`);
  } catch (err) {
    console.warn(`${label} RELEVANCE SCREEN: rerank error — LLM fallback:`, err);
  }

  // ── Fallback: LLM screen over every candidate, batched, closed semantics ──
  const llmScores = opts.llmScores ?? defaultLlmScores(addCost, costStep);
  const coreIds = new Set<string>();
  const dropIds = new Set<string>();
  let totalCost = 0;
  for (let off = 0; off < candidates.length; off += LLM_BATCH) {
    const batch = candidates.slice(off, off + LLM_BATCH);
    let scores: Record<string, number> | null = null;
    try { scores = await llmScores(query, batch); } catch { scores = null; }
    if (!scores || Object.keys(scores).length === 0) {
      console.error(`${label} RELEVANCE SCREEN: MODE FERMÉ — reranker unavailable and LLM screen failed; ${candidates.length} additions dropped`);
      return closed(candidates, totalCost || undefined);
    }
    batch.forEach((s: any, i: number) => {
      if (!s?.id) return;
      const sc = scores![String(i)];
      if (sc === 2 || sc === 3) { coreIds.add(s.id); s.relevanceVerified = true; }
      else dropIds.add(s.id); // 0 off-topic, 1 tangential, missing → dropped
    });
  }
  return { dropIds, tangentialIds: new Set(), coreIds, correctCount: coreIds.size, screened: candidates.length, costUsd: totalCost || undefined, method: 'llm-fallback' };
}

function defaultLlmScores(addCost: (usd: number | undefined, step: string) => void, costStep: string) {
  return async (query: string, batch: any[]): Promise<Record<string, number> | null> => {
    const { callLLM } = await import('../../llm/unified-llm');
    const { parseJson } = await import('../json-utils');
    const listing = batch
      .map((s: any, i: number) => `${i}: ${(s.title || 'untitled').slice(0, 120)} — ${(s.abstract || '').replace(/\s+/g, ' ').slice(0, 300)}`)
      .join('\n');
    const rel = await callLLM({
      messages: [
        { role: 'system', content: 'You are a research librarian. Score topical relevance precisely. Output JSON only.' },
        {
          role: 'user',
          content: `RESEARCH QUESTION: "${query}"\n\nScore each numbered source:\n0 = off-topic (does not inform the question)\n1 = tangential (related domain, no usable evidence)\n2 = relevant\n3 = core evidence\nReturn {"scores":{"0":2,"1":0,...}} covering every index 0-${batch.length - 1}. An index you omit is treated as off-topic.\n\n${listing}`,
        },
      ],
      temperature: 0,
      jsonMode: true,
      maxTokens: 1200,
      enableCache: true,
      task: 'editor_in_chief',
    });
    addCost(rel.costUsd, costStep);
    const parsed = parseJson<{ scores?: Record<string, number> }>(rel.content);
    return parsed?.scores ?? null;
  };
}
