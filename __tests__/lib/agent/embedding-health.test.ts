import { getEmbeddingHealth, resetEmbeddingHealth, embedTextDetailed } from '@/lib/agent/semantic-engine';
import { getRateLimiter } from '@/lib/http-client';

describe('embedding health (radar run 2026-12-02: Cohere 402)', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; jest.restoreAllMocks(); resetEmbeddingHealth(); });

  it('disables Cohere for the process on HTTP 402 and counts zero vectors', async () => {
    delete process.env.OPENAI_API_KEY;
    process.env.COHERE_API_KEY = 'test-cohere-key-xxxxxxxx';
    process.env.NOMOSX_EMBEDDINGS = '1';
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('payment required', { status: 402 }) as any);
    await embedTextDetailed('first');
    await embedTextDetailed('second');
    const h = getEmbeddingHealth();
    expect(h.cohereDead).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1); // second call never reaches Cohere
    expect(h.degraded).toBe(true);
  });

  it('rate-limits Tavily', () => {
    expect(getRateLimiter('tavily')).not.toBeNull();
  });
});
