import { screenSourcesForRelevance } from '@/lib/agent/pipeline-steps/relevance-screen';

const cands = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, title: `t${i}`, abstract: `a${i}` }));
const noCost = () => {};
const unavailableRerank = async () => ({ keepIds: new Set<string>(), dropIds: new Set<string>(), stats: { unavailable: true } as any });

describe('late relevance screen — closed semantics (P0 étape 1)', () => {
  it('uses the rerank pass: anything not kept is dropped', async () => {
    const res = await screenSourcesForRelevance({
      query: 'q', candidates: cands(3), label: 't', addCost: noCost,
      rerankPass: async () => ({ keepIds: new Set(['s0']), dropIds: new Set(['s1']), stats: { unavailable: false } as any }),
    });
    expect(res!.method).toBe('rerank');
    expect([...res!.coreIds]).toEqual(['s0']);
    expect(res!.dropIds.has('s1')).toBe(true);
    expect(res!.dropIds.has('s2')).toBe(true); // unscored → dropped
  });

  it('LLM fallback screens EVERY candidate (no 50 cap), in batches', async () => {
    const batches: number[] = [];
    const res = await screenSourcesForRelevance({
      query: 'q', candidates: cands(120), label: 't', addCost: noCost, rerankPass: unavailableRerank,
      llmScores: async (_q, batch) => { batches.push(batch.length); return Object.fromEntries(batch.map((_: any, i: number) => [String(i), 2])); },
    });
    expect(batches).toEqual([50, 50, 20]);
    expect(res!.screened).toBe(120);
    expect(res!.coreIds.size).toBe(120);
  });

  it('fallback: missing index and tangential are dropped', async () => {
    const res = await screenSourcesForRelevance({
      query: 'q', candidates: cands(4), label: 't', addCost: noCost, rerankPass: unavailableRerank,
      llmScores: async () => ({ '0': 3, '1': 1, '2': 0 }), // index 3 missing
    });
    expect([...res!.coreIds]).toEqual(['s0']);
    expect(['s1', 's2', 's3'].every((id) => res!.dropIds.has(id))).toBe(true);
    expect(res!.tangentialIds.size).toBe(0);
  });

  it('MODE FERMÉ: reranker unavailable and LLM failed → every addition dropped', async () => {
    const res = await screenSourcesForRelevance({
      query: 'q', candidates: cands(5), label: 't', addCost: noCost, rerankPass: unavailableRerank,
      llmScores: async () => null,
    });
    expect(res!.failedClosed).toBe(true);
    expect(res!.dropIds.size).toBe(5);
    expect(res!.coreIds.size).toBe(0);
  });

  it('kept sources are marked relevance-verified (for the corpus-cap singleton rule)', async () => {
    const c = cands(2);
    await screenSourcesForRelevance({
      query: 'q', candidates: c, label: 't', addCost: noCost,
      rerankPass: async () => ({ keepIds: new Set(['s1']), dropIds: new Set(['s0']), stats: { unavailable: false } as any }),
    });
    expect((c[1] as any).relevanceVerified).toBe(true);
    expect((c[0] as any).relevanceVerified).toBeUndefined();
  });
});
