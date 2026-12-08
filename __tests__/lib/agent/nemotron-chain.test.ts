/**
 * Nemotron-only chain (review 2026-12-08): self-hosted /embed serves queries
 * only, documents never pass through it, NIM is a bounded same-model fallback,
 * keyword-only degradation is consigned, the local service is retried after a
 * 5-minute rest, and no other model's vector is ever produced.
 */
const LOCAL_URL = 'http://127.0.0.1:8090/embed';
const NIM_URL = 'https://integrate.api.nvidia.com/v1/embeddings';

function vec1536(seed: number): number[] {
  const v = new Array(1536).fill(0);
  v[seed % 1536] = 1;
  return v;
}

function makeFetch(handlers: {
  localOk?: boolean;
  nimOk?: boolean;
  calls: { local: number; nim: number; other: number };
}) {
  // direct assignment — jest.spyOn loses the fetch property after restoreAllMocks in this env
  const impl: any = async (input: any, init?: any) => {
    const url = String(typeof input === 'string' ? input : input?.url ?? '');
    const body = JSON.parse(init?.body ?? '{}');
    if (url.startsWith(LOCAL_URL)) {
      handlers.calls.local++;
      if (!handlers.localOk) throw new Error('connection refused');
      return new Response(JSON.stringify({
        embeddings: body.texts.map((_: string, i: number) => vec1536(i + 1)),
      }), { status: 200 }) as any;
    }
    if (url.startsWith(NIM_URL)) {
      handlers.calls.nim++;
      if (!handlers.nimOk) return new Response('server error', { status: 500 }) as any;
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return new Response(JSON.stringify({
        data: inputs.map((_: string, i: number) => ({ index: i, embedding: vec1536(i + 100) })),
      }), { status: 200 }) as any;
    }
    handlers.calls.other++;
    throw new Error(`unexpected fetch ${url.slice(0, 80)}`);
  };
  (globalThis as any).fetch = impl;
  return impl;
}

describe('nemotron-only embedding chain (review corrections 2026-12-08)', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; jest.restoreAllMocks(); jest.resetModules(); });

  const load = () => {
    process.env.EMBEDDING_BACKEND = 'nvidia';
    process.env.NVIDIA_API_KEY = 'nvapi-test-key-xxxxxxxx';
    return require('@/lib/agent/semantic-engine') as typeof import('@/lib/agent/semantic-engine');
  };

  it('1. a query is served by the local service — NIM is never called', async () => {
    const calls = { local: 0, nim: 0, other: 0 };
    makeFetch({ localOk: true, nimOk: true, calls });
    const se = load();
    const r = await se.embedTextDetailed('politique monétaire', 'search_query');
    expect(r.model).toBe('nemotron-3.5-embed-1b');
    expect(r.embedding.some(x => x !== 0)).toBe(true);
    expect(calls.local).toBe(1);
    expect(calls.nim).toBe(0);
  });

  it('2. a document never passes through the local service — bounded NIM serves it', async () => {
    const calls = { local: 0, nim: 0, other: 0 };
    makeFetch({ localOk: true, nimOk: true, calls });
    const se = load();
    const r = await se.embedTextDetailed('a long academic abstract about monetary policy', 'search_document');
    expect(calls.local).toBe(0);
    expect(calls.nim).toBe(1);
    expect(r.model).toBe('nemotron-3.5-embed-1b');
    expect(se.getEmbeddingHealth().nimFallbackUsed).toBe(1);
  });

  it('3. local down + NIM cap reached → keyword-only, consigned, never another model', async () => {
    const calls = { local: 0, nim: 0, other: 0 };
    makeFetch({ localOk: false, nimOk: true, calls });
    process.env.NOMOSX_NIM_FALLBACK_MAX = '2';
    const se = load();
    // local outage is observed through a query (the only input type the local
    // service serves) — bounded NIM absorbs it, consuming 1 of the cap
    await se.embedTextDetailed('a query', 'search_query');
    // one document via NIM exhausts the cap
    await se.embedTextDetailed('doc one', 'search_document');
    // next document: cap reached — keyword-only degradation, zero vector, model none
    const r = await se.embedTextDetailed('doc two', 'search_document');
    expect(r.model).toBe('none');
    expect(r.embedding.every(x => x === 0)).toBe(true);
    const h = se.getEmbeddingHealth();
    expect(h.nimFallbackCapped).toBe(true);
    expect(h.keywordOnlyMode).toBe(true);
    expect(h.localServiceDown).toBe(true);
    // and never a vector from another model at any point
    expect(calls.other).toBe(0);
  });

  it('4. the local service is retried after the 5-minute rest', async () => {
    const calls = { local: 0, nim: 0, other: 0 };
    makeFetch({ localOk: false, nimOk: true, calls });
    const se = load();
    await se.embedTextDetailed('query one', 'search_query');
    expect(calls.local).toBe(1);
    // still inside the rest window: no new local attempt
    await se.embedTextDetailed('query two', 'search_query');
    expect(calls.local).toBe(1);
    // advance past the 5-minute rest
    const now = jest.spyOn(Date, 'now');
    const t0 = Date.now();
    now.mockImplementation(() => t0 + 5 * 60_000 + 1000);
    await se.embedTextDetailed('query three', 'search_query');
    expect(calls.local).toBe(2);
  });

  it('5. resetEmbeddingHealth clears keywordOnlyMode, localServiceDown and the NIM counter', async () => {
    const calls = { local: 0, nim: 0, other: 0 };
    makeFetch({ localOk: false, nimOk: true, calls });
    process.env.NOMOSX_NIM_FALLBACK_MAX = '1';
    const se = load();
    await se.embedTextDetailed('doc a', 'search_document');
    await se.embedTextDetailed('doc b', 'search_document');
    expect(se.getEmbeddingHealth().keywordOnlyMode).toBe(true);
    se.resetEmbeddingHealth();
    const h = se.getEmbeddingHealth();
    expect(h.keywordOnlyMode).toBe(false);
    expect(h.localServiceDown).toBe(false);
    expect(h.nimFallbackUsed).toBe(0);
    expect(h.nimFallbackCapped).toBe(false);
  });

  it('6. mass encoding is structurally exempt from the NIM cap', async () => {
    const calls = { local: 0, nim: 0, other: 0 };
    makeFetch({ localOk: true, nimOk: true, calls });
    process.env.NOMOSX_NIM_FALLBACK_MAX = '2';
    const se = load();
    se.exemptMassEncodingFromNimCap();
    // far beyond the cap of 2 — every document must still be embedded
    for (let i = 0; i < 5; i++) {
      const r = await se.embedTextDetailed(`mass doc ${i}`, 'search_document');
      expect(r.model).toBe('nemotron-3.5-embed-1b');
      expect(r.embedding.some(x => x !== 0)).toBe(true);
    }
    expect(calls.nim).toBe(5);
    // and the cap was never engaged — no refusal, no degradation
    expect(se.getEmbeddingHealth().nimFallbackCapped).toBe(false);
    expect(se.getEmbeddingHealth().keywordOnlyMode).toBe(false);
  });

  it('7. two successive runs in the same process each start the cap from zero', async () => {
    const calls = { local: 0, nim: 0, other: 0 };
    makeFetch({ localOk: false, nimOk: true, calls });
    process.env.NOMOSX_NIM_FALLBACK_MAX = '1';
    const se = load();
    // run 1: consumes the whole cap, second document degrades
    await se.embedTextDetailed('run1 doc', 'search_document');
    const r1 = await se.embedTextDetailed('run1 doc over', 'search_document');
    expect(r1.model).toBe('none');
    expect(se.getEmbeddingHealth().nimFallbackCapped).toBe(true);
    // run 2 starts — pipeline-init calls resetEmbeddingHealth
    se.resetEmbeddingHealth();
    const r2 = await se.embedTextDetailed('run2 doc', 'search_document');
    expect(r2.model).toBe('nemotron-3.5-embed-1b');
    expect(r2.embedding.some(x => x !== 0)).toBe(true);
    expect(se.getEmbeddingHealth().nimFallbackUsed).toBe(1);
    expect(se.getEmbeddingHealth().nimFallbackCapped).toBe(false);
  });

  it('8. a local service refusing to serve (failed startup self-check) degrades to capped NIM then keyword-only', async () => {
    // the /embed service answers 503 when its startup parity self-check fails
    // (cos < 0.99 vs the reference vectors) — the chain must treat the refusal
    // exactly like an outage: bounded NIM, then keyword-only. Never another model.
    const calls = { local: 0, nim: 0, other: 0 };
    const impl: any = async (input: any, init?: any) => {
      const url = String(typeof input === 'string' ? input : input?.url ?? '');
      const body = JSON.parse(init?.body ?? '{}');
      if (url.startsWith(LOCAL_URL)) {
        calls.local++;
        return new Response('parity self-check failed — refusing to serve', { status: 503 }) as any;
      }
      if (url.startsWith(NIM_URL)) {
        calls.nim++;
        const inputs = Array.isArray(body.input) ? body.input : [body.input];
        return new Response(JSON.stringify({
          data: inputs.map((_: string, i: number) => ({ index: i, embedding: vec1536(i + 100) })),
        }), { status: 200 }) as any;
      }
      calls.other++;
      throw new Error(`unexpected fetch ${url.slice(0, 80)}`);
    };
    (globalThis as any).fetch = impl;
    process.env.NOMOSX_NIM_FALLBACK_MAX = '1';
    const se = load();
    // query: local refuses -> bounded NIM serves (same model, cap 1)
    const r1 = await se.embedTextDetailed('a query', 'search_query');
    expect(r1.model).toBe('nemotron-3.5-embed-1b');
    expect(calls.local).toBe(1);
    expect(calls.nim).toBe(1);
    expect(se.getEmbeddingHealth().localServiceDown).toBe(true);
    // cap now spent — next embedding degrades keyword-only
    const r2 = await se.embedTextDetailed('another query', 'search_query');
    expect(r2.model).toBe('none');
    expect(se.getEmbeddingHealth().keywordOnlyMode).toBe(true);
    expect(calls.other).toBe(0);
  });
});
