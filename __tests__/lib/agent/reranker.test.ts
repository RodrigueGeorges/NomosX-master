import { rerankPairs, rerankAll } from '@/lib/agent/reranker';

function mockFetch(status: number, body?: any): typeof fetch {
  return (async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  })) as any;
}

describe('reranker client (mode fermé contract)', () => {
  it('returns sigmoid scores aligned with documents', async () => {
    const f = mockFetch(200, { scores: [0.9, 0.1], model: 'BAAI/bge-reranker-v2-m3', elapsed_ms: 42 });
    const r = await rerankPairs('q', ['a', 'b'], { fetchImpl: f });
    expect(r!.scores).toEqual([0.9, 0.1]);
    expect(r!.elapsedMs).toBe(42);
  });

  it('503 (loading) yields null — never silent scores', async () => {
    const r = await rerankPairs('q', ['a'], { fetchImpl: mockFetch(503, { error: 'loading' }) });
    expect(r).toBeNull();
  });

  it('network failure yields null', async () => {
    const f = (async () => { throw new Error('conn refused'); }) as any;
    expect(await rerankPairs('q', ['a'], { fetchImpl: f })).toBeNull();
  });

  it('shape mismatch yields null', async () => {
    const r = await rerankPairs('q', ['a', 'b'], { fetchImpl: mockFetch(200, { scores: [0.5] }) });
    expect(r).toBeNull();
  });

  it('rerankAll batches beyond 32 and fails closed if any batch fails', async () => {
    const docs = Array.from({ length: 70 }, (_, i) => `doc${i}`);
    const ok = mockFetch(200, undefined);
    // dynamic scores matching each batch size
    const dyn = (async (_u: any, init: any) => {
      const n = JSON.parse(init.body).documents.length;
      return { ok: true, status: 200, json: async () => ({ scores: Array(n).fill(0.5), model: 'm', elapsed_ms: 1 }) };
    }) as any;
    const r = await rerankAll('q', docs, { fetchImpl: dyn });
    expect(r!.scores.length).toBe(70);
    const fail = await rerankAll('q', docs, { fetchImpl: mockFetch(503) });
    expect(fail).toBeNull();
    void ok;
  });

  it('empty input short-circuits without a call', async () => {
    let called = false;
    const f = (async () => { called = true; return { ok: true, json: async () => ({}) }; }) as any;
    const r = await rerankPairs('q', [], { fetchImpl: f });
    expect(r!.scores).toEqual([]);
    expect(called).toBe(false);
  });
});
