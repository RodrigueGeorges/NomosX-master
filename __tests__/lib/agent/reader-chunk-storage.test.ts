/**
 * Chunk-storage invariant — the SourceChunk table sat empty for months
 * because storeSourceChunks existed but was never called: full texts were
 * read, extracted, and the passages thrown away. Citation-level verification
 * depends on those passages. This test fails if a run reads full texts
 * without storing chunks.
 */

const upsertMock = jest.fn(async () => ({}));

jest.mock('@/lib/db', () => ({
  prisma: {
    sourceChunk: { upsert: upsertMock },
  },
}));

jest.mock('@/lib/llm/unified-llm', () => ({
  callLLM: jest.fn(async () => ({
    content: JSON.stringify({
      sourceType: 'news',
      claims: ['claim one'],
      methods: [],
      results: [],
      limitations: [],
      confidence: 'medium',
      quantitative: { effectSizes: [], sampleSizes: [], statisticalTests: [], keyMetrics: [] },
    }),
    provider: 'mock', model: 'mock', tokensInput: 1, tokensOutput: 1, costUsd: 0,
  })),
}));

jest.mock('@/lib/governance/index', () => ({
  AgentRole: { READER: 'READER' },
  assertPermission: jest.fn(),
}));

jest.mock('@sentry/nextjs', () => ({ captureException: jest.fn() }));

// long article body so the extraction survives the >300/500 char floors
const ARTICLE = 'Iranian asymmetric naval strategy in the Persian Gulf relies on swarm tactics. '.repeat(40);

beforeEach(() => {
  upsertMock.mockClear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  // the news-article fetch cascade uses global fetch — serve a rich article
  global.fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    text: async () => `<html><body><article><p>${ARTICLE}</p></article></body></html>`,
    headers: new Headers({ 'content-type': 'text/html' }),
  })) as unknown as typeof fetch;
});
afterEach(() => jest.restoreAllMocks());

describe('reader chunk storage invariant', () => {
  it('a full-text read stores chunks in SourceChunk — fails when the wiring is removed', async () => {
    const { readerAgentV3 } = await import('@/lib/agent/reader-agent-v3');
    const source = {
      id: 'src-test-1',
      title: 'Asymmetric naval strategy in the Gulf',
      url: 'https://example-news.com/article-1',
      provider: 'bing-news', // NEWS_PROVIDERS member — triggers the article fetch
      abstract: 'short abstract',
      year: 2024,
    };
    const results = await readerAgentV3([source], { enablePdf: false, maxConcurrency: 1, timeout: 15000 });

    expect(results).toHaveLength(1);
    expect(results[0].readingDepth).toBe('full_text');
    // THE invariant: full text read ⇒ passages stored
    expect(upsertMock).toHaveBeenCalled();
    expect((results[0] as any).chunksStored).toBeGreaterThan(0);
    // each upsert carries the source id and content hash
    const arg = upsertMock.mock.calls[0][0] as any;
    expect(arg.create.sourceId).toBe('src-test-1');
    expect(arg.create.contentHash).toMatch(/^[0-9a-f]{64}$/);
  }, 30000);

  it('an abstract-only read stores nothing — no fake passages', async () => {
    const { readerAgentV3 } = await import('@/lib/agent/reader-agent-v3');
    // no url, no pdfUrl — nothing to fetch, pure abstract path
    const source = {
      id: 'src-test-2',
      title: 'Abstract only source',
      provider: 'openalex',
      abstract: ARTICLE.slice(0, 600),
      year: 2024,
    };
    const results = await readerAgentV3([source], { enablePdf: false, maxConcurrency: 1, timeout: 15000 });
    expect(results[0].readingDepth).not.toBe('full_text');
    expect(upsertMock).not.toHaveBeenCalled();
  }, 30000);
});
