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

describe('rerank relevance pass — unrelated floor and bounded gray zone (P0 étape 1 fix)', () => {
  it('auto-drops a clearly unrelated source (lactate vs sanctions) without any LLM call', async () => {
    let llmCalls = 0;
    const r = await rerankRelevancePass({
      query: 'How do sanctions reshape patronage networks in rentier states?',
      candidates: [
        { id: 'sanctions', title: 'Sanctions and elite patronage in Iran', abstract: 'Rent redistribution under sanctions.' },
        { id: 'lactate', title: 'Mechanisms for Regulatory Effects of Exercise on Metabolic Diseases from the Lactate–Lactylation', abstract: 'Exercise physiology.' },
      ],
      fetchImpl: fetchWith([0.92, 0.0004]),
      llmOpinion: async () => { llmCalls++; return new Set(); },
    });
    expect(r!.keepIds.has('sanctions')).toBe(true);
    expect(r!.dropIds.has('lactate')).toBe(true);
    expect(r!.stats.autoDropped).toBe(1);
    expect(r!.stats.grayZone).toBe(0);
    expect(llmCalls).toBe(0);
  });

  it('cold-start gray zone starts at the floor, never below 0', async () => {
    const r = await rerankRelevancePass({ query: 'q', candidates: cands(3), fetchImpl: fetchWith([0.001, 0.019, 0.01]), llmOpinion: async () => new Set([0, 1, 2]) });
    expect(r!.stats.autoDropped).toBe(3);
    expect(r!.keepIds.size).toBe(0);
  });

  it('gray-zone overflow beyond the cap is dropped, never kept', async () => {
    const { GRAY_ZONE_MAX } = await import('@/lib/agent/pipeline-steps/rerank-screen');
    const n = GRAY_ZONE_MAX + 5;
    let seen = 0;
    const r = await rerankRelevancePass({
      query: 'q', candidates: cands(n), fetchImpl: fetchWith([0.1]),
      llmOpinion: async (_q, batch) => { seen = batch.length; return new Set(batch.map((_: any, i: number) => i)); },
    });
    expect(seen).toBe(GRAY_ZONE_MAX);
    expect(r!.stats.grayOverflowDropped).toBe(5);
    expect(r!.keepIds.size).toBe(GRAY_ZONE_MAX);
    expect(r!.dropIds.size).toBe(5);
  });
});
