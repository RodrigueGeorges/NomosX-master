// Local runtime mocked: a fake EmbeddingGemma returning 768-dim unit vectors,
// or a load failure when LOCAL_FAIL is set.
jest.mock('@huggingface/transformers', () => ({
  AutoTokenizer: { from_pretrained: async () => { if (process.env.LOCAL_FAIL) throw new Error('hub unreachable'); return (texts: string[]) => ({ texts }); } },
  AutoModel: { from_pretrained: async () => async (inputs: { texts: string[] }) => ({
    sentence_embedding: { tolist: () => inputs.texts.map((t: string) => { const v = new Array(768).fill(0); v[t.length % 768] = 1; return v; }) },
  }) },
}), { virtual: true });

describe('embedding backends (radar run 2026-12-02: Cohere 402, OpenAI dead)', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; jest.restoreAllMocks(); jest.resetModules(); });

  const load = () => require('@/lib/agent/semantic-engine') as typeof import('@/lib/agent/semantic-engine');

  it('disables Cohere for the process on HTTP 402 and counts zero vectors when nothing else works', async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    process.env.COHERE_API_KEY = 'test-cohere-key-xxxxxxxx';
    process.env.LOCAL_FAIL = '1';
    const se = load();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('payment required', { status: 402 }) as any);
    await se.embedTextDetailed('first');
    await se.embedTextDetailed('second');
    const h = se.getEmbeddingHealth();
    expect(h.cohereDead).toBe(true);
    // 2 fetches: nemotronlocal is probed first in auto order (keyless local
    // service — its 402 here is the mocked catch-all), then cohere's own 402.
    // The invariant this test pins is intact: neither is retried on the 2nd call.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(h.degraded).toBe(true);
  });

  it('falls back to the local open-weights model instead of zero vectors, tagged with its own model name', async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.COHERE_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    const se = load();
    const r = await se.embedTextDetailed('hello world', 'search_query');
    expect(r.model).toBe(se.LOCAL_EMBED_MODEL);
    expect(r.embedding).toHaveLength(1536);
    expect(r.embedding.slice(768).every(x => x === 0)).toBe(true);
    expect(se.getEmbeddingHealth().degraded).toBe(false);
  });

  it('EMBEDDING_BACKEND=local pins one model for the whole store and batches', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-xxxxxxxxxxxxxxxxxxxxxxxx';
    process.env.EMBEDDING_BACKEND = 'local';
    const se = load();
    expect(se.embeddingBackendOrder()).toEqual(['local']);
    expect(se.activeEmbeddingModel()).toBe(se.LOCAL_EMBED_MODEL);
    const r = await se.embedBatchDetailed(Array.from({ length: 40 }, (_, i) => `doc ${i}`));
    expect(r.model).toBe(se.LOCAL_EMBED_MODEL);
    expect(r.embeddings).toHaveLength(40);
  });

  it('uses the EmbeddingGemma task prefixes and keeps cosine unchanged by padding', () => {
    const se = load();
    expect(se.localPrefix('q', 'search_query')).toBe('task: search result | query: q');
    expect(se.localPrefix('d', 'search_document')).toBe('title: none | text: d');
    const a = [0.6, 0.8], b = [0.8, 0.6];
    expect(se.cosineSimilarity(se.padToDims(a), se.padToDims(b))).toBeCloseTo(0.96, 5);
  });

  it('rate-limits Tavily', () => {
    const { getRateLimiter } = require('@/lib/http-client');
    expect(getRateLimiter('tavily')).not.toBeNull();
  });

  it('google backend: native 1536 dims via batchEmbedContents, tagged gemini-embedding-001', async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.COHERE_API_KEY;
    process.env.GOOGLE_API_KEY = 'test-google-key-xxxxxxxx';
    process.env.EMBEDDING_BACKEND = 'google';
    const se = load();
    // direct assignment: jest.spyOn cannot re-attach to globalThis.fetch after restoreAllMocks (lazy Node global)
    let fetchCalls = 0;
    (globalThis as any).fetch = async (url: any, init: any) => {
      fetchCalls++;
      const body = JSON.parse(init.body);
      expect(String(url)).toContain('batchEmbedContents');
      expect(body.requests[0].outputDimensionality).toBe(1536);
      return new Response(JSON.stringify({
        embeddings: body.requests.map(() => ({ values: Array.from({ length: 1536 }, (_, i) => i === 0 ? 1 : 0) })),
      }), { status: 200 }) as any;
    };
    const r = await se.embedBatchDetailed(['doc one', 'doc two'], 'search_document');
    expect(r.model).toBe('gemini-embedding-001');
    expect(r.embeddings).toHaveLength(2);
    expect(r.embeddings[0]).toHaveLength(1536);
    expect(fetchCalls).toBe(1);
    expect(se.activeEmbeddingModel()).toBe('gemini-embedding-001');
    expect(se.embeddingBackendOrder()).toEqual(['google']);
  });

  it('google backend: query uses RETRIEVAL_QUERY task type, auth 403 disables for the process', async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.COHERE_API_KEY;
    process.env.GOOGLE_API_KEY = 'test-google-key-xxxxxxxx';
    process.env.EMBEDDING_BACKEND = 'google';
    process.env.LOCAL_FAIL = '1';
    const se = load();
    let capturedTask = '';
    let fetchCalls = 0;
    (globalThis as any).fetch = async (_url: any, init: any) => {
      fetchCalls++;
      capturedTask = JSON.parse(init.body).requests[0].taskType;
      return new Response('forbidden', { status: 403 }) as any;
    };
    await se.embedTextDetailed('a query', 'search_query');
    expect(capturedTask).toBe('RETRIEVAL_QUERY');
    // dead after 403: no further google fetch even though local also failed
    await se.embedTextDetailed('another query', 'search_query');
    expect(fetchCalls).toBe(1);
  });

  it('auto order puts the nemotron space first — the corpus is nemotron-embedded, other spaces are wrong-space degradation', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-xxxxxxxxxxxxxxxxxxxxxxxx';
    process.env.GOOGLE_API_KEY = 'test-google-key-xxxxxxxx';
    process.env.COHERE_API_KEY = 'test-cohere-key-xxxxxxxx';
    delete process.env.EMBEDDING_BACKEND;
    const se = load();
    // 99.9% of the corpus is embedded with nemotron-3.5-embed-1b: query vectors
    // MUST live in that space (2026-12-13 correctness fix) — wrong-space
    // backends survive only as last-resort degradation behind it.
    expect(se.embeddingBackendOrder()).toEqual(['nemotronlocal', 'nvidia', 'openai', 'google', 'cohere', 'local']);
  });
});
