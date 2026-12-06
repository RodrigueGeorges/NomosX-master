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
    process.env.COHERE_API_KEY = 'test-cohere-key-xxxxxxxx';
    process.env.LOCAL_FAIL = '1';
    const se = load();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('payment required', { status: 402 }) as any);
    await se.embedTextDetailed('first');
    await se.embedTextDetailed('second');
    const h = se.getEmbeddingHealth();
    expect(h.cohereDead).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(h.degraded).toBe(true);
  });

  it('falls back to the local open-weights model instead of zero vectors, tagged with its own model name', async () => {
    delete process.env.OPENAI_API_KEY;
    delete process.env.COHERE_API_KEY;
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
});
