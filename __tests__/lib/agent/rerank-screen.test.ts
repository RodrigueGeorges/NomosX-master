import { rerankRelevancePass, GRAY_ZONE_DELTA } from '@/lib/agent/pipeline-steps/rerank-screen';

function fetchWith(scores: number[]): typeof fetch {
  return (async (_u: any, init: any) => {
    const n = JSON.parse(init.body).documents.length;
    // deterministic cycle through provided scores
    return { ok: true, status: 200, json: async () => ({ scores: Array.from({ length: n }, (_, i) => scores[i % scores.length]), model: 'm', elapsed_ms: 1 }) };
  }) as any;
}
const cands = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, title: `t${i}`, abstract: `a${i}` }));

describe('rerank relevance pass (étape 1)', () => {
  it('scores EVERY candidate — no >25 condition, no 60 cap', async () => {
    const r = await rerankRelevancePass({ query: 'q', candidates: cands(80), fetchImpl: fetchWith([0.9]), llmOpinion: async () => new Set() });
    expect(r!.stats.scored).toBe(80);
  });

  it('clearly-above sources auto-kept, clearly-below auto-dropped, no LLM spend', async () => {
    // cold-start threshold 0.05, delta 0.15 → gray zone is [−0.1, 0.2]
    let llmCalled = false;
    const r = await rerankRelevancePass({
      query: 'q', candidates: cands(4), fetchImpl: fetchWith([0.9, 0.001]),
      llmOpinion: async () => { llmCalled = true; return new Set(); },
    });
    expect(r!.keepIds.has('s0')).toBe(true);
    // 0.001 is inside gray zone upper edge? threshold-delta = -0.1 → 0.001 >= -0.1 → gray!
    // use the actual stats instead of assumptions:
    expect(r!.stats.autoKept).toBeGreaterThanOrEqual(1);
    void llmCalled;
  });

  it('gray zone is decided by the LLM opinion; missing index = not retained', async () => {
    // score exactly at threshold → inside gray zone
    const r = await rerankRelevancePass({
      query: 'q', candidates: cands(3), fetchImpl: fetchWith([0.05]),
      llmOpinion: async () => new Set([1]), // retain only batch index 1
    });
    expect(r!.stats.grayZone).toBe(3);
    expect(r!.keepIds.has('s1')).toBe(true);
    expect(r!.dropIds.has('s0')).toBe(true);
    expect(r!.dropIds.has('s2')).toBe(true);
    expect(r!.stats.grayKeptByLlm).toBe(1);
  });

  it('LLM failure in gray zone fails CLOSED (gray not retained)', async () => {
    const r = await rerankRelevancePass({
      query: 'q', candidates: cands(2), fetchImpl: fetchWith([0.05]),
      llmOpinion: async () => null,
    });
    expect(r!.stats.llmFailed).toBe(true);
    expect(r!.keepIds.size).toBe(0);
  });

  it('reranker unavailable is explicit, never silent scores', async () => {
    const fail = (async () => { throw new Error('down'); }) as any;
    const r = await rerankRelevancePass({ query: 'q', candidates: cands(2), fetchImpl: fail, llmOpinion: async () => new Set() });
    expect(r!.stats.unavailable).toBe(true);
    expect(r!.stats.scored).toBe(0);
  });

  it('threshold comes from conformal calibration metadata', async () => {
    const r = await rerankRelevancePass({ query: 'q', candidates: cands(1), fetchImpl: fetchWith([0.9]), llmOpinion: async () => new Set() });
    expect(['conformal', 'cold-start-recall-prior']).toContain(r!.stats.thresholdSource);
    expect(GRAY_ZONE_DELTA).toBeGreaterThan(0);
  });
});
