import { parseBelief, familyOfProvider } from '@/lib/agent/agentic-forecasters';

describe('parseBelief', () => {
  it('parses a valid belief state and clamps p', () => {
    const b = parseBelief(JSON.stringify({
      p: 1.4, confidence: 'high',
      evidenceFor: ['c1: supports'], evidenceAgainst: [],
      openQuestions: ['q?'], baseRate: 'br', links: { '2': 0.7, '3': -0.5 },
    }));
    expect(b).not.toBeNull();
    expect(b!.p).toBe(0.98); // clamped
    expect(b!.confidence).toBe('high');
    expect(b!.links[2]).toBeCloseTo(0.7, 5);
    expect(b!.links[3]).toBe(0.02); // clamped
  });

  it('rejects malformed responses — a null belief, never a guess', () => {
    expect(parseBelief('not json')).toBeNull();
    expect(parseBelief('{"confidence":"high"}')).toBeNull(); // no p
    expect(parseBelief('{"p":"high"}')).toBeNull();
  });

  it('tolerates missing optional fields', () => {
    const b = parseBelief('{"p":0.4}');
    expect(b).not.toBeNull();
    expect(b!.confidence).toBe('low');
    expect(b!.links).toEqual({});
    expect(b!.openQuestions).toEqual([]);
  });
});

describe('familyOfProvider', () => {
  it('derives family from the resolved model id on freepool', () => {
    expect(familyOfProvider('freepool', 'groq/llama-3.3-70b')).toBe('meta-llama');
    expect(familyOfProvider('freepool', 'qwen/qwen3-32b')).toBe('qwen');
    expect(familyOfProvider('freepool', 'google/gemini-2.0')).toBe('google');
    expect(familyOfProvider('freepool', 'cohere/command-a')).toBe('cohere');
    expect(familyOfProvider('freepool', 'unknown/model-x')).toBe('model-x');
  });

  it('maps known providers directly', () => {
    expect(familyOfProvider('glm')).toBe('glm');
    expect(familyOfProvider('kimi')).toBe('kimi');
    expect(familyOfProvider('deepseek')).toBe('deepseek');
  });
});

// ── Search tool in the belief loop, equal weights, 2-98 % bounds (2026-12-06) ──
jest.mock('@/lib/llm/unified-llm', () => ({
  callLLM: jest.fn(),
  getAvailableProviders: () => ['glm', 'kimi', 'google'],
  getSuspendedProviders: async () => [],
}));
import { callLLM } from '@/lib/llm/unified-llm';
import { runAgenticForecasters, voteWeight } from '@/lib/agent/agentic-forecasters';
import { toSnippet, cascadeSearch, formatSnippets } from '@/lib/agent/forecast-search';

const CARDS = Array.from({ length: 6 }, (_, i) => ({
  id: `card-00000${i}`, title: `Card ${i}`, excerpt: `Evidence ${i}`, qualityScore: 70, relevance: 0.8,
})) as any[];
const Q = { linkId: -1, claim: 'question' } as any;

function scripted(perProvider: Record<string, Array<Record<string, unknown>>>) {
  const seen: Record<string, number> = {};
  (callLLM as jest.Mock).mockReset().mockImplementation(async (req: { provider: string }) => {
    const i = (seen[req.provider] = (seen[req.provider] ?? -1) + 1);
    const seq = perProvider[req.provider];
    const step = seq[Math.min(i, seq.length - 1)];
    return { content: JSON.stringify(step), costUsd: 0.001 };
  });
}

describe('agentic forecasters — search tool, weights, bounds', () => {
  it('runs a requested search and feeds the snippets into the next iteration', async () => {
    const stable = { p: 0.4, confidence: 'medium', openQuestions: [], links: {} };
    scripted({
      glm: [{ p: 0.5, confidence: 'low', openQuestions: ['vote date?'], search: 'Senate vote date SAFE Banking Act', links: {} }, stable, stable, stable],
      kimi: [stable, stable, stable],
      google: [stable, stable, stable],
    });
    const search = jest.fn(async () => [{ title: 'Senate schedules vote', snippet: 'Vote set for 12 May.', url: 'https://x.test', date: '2026-04-30', provider: 'stub' }]);
    const r = await runAgenticForecasters({ question: 'Will the Act pass?', uncertainties: [Q], cards: CARDS, search });
    expect(search).toHaveBeenCalledTimes(1);
    const glmCalls = (callLLM as jest.Mock).mock.calls.filter(c => c[0].provider === 'glm');
    expect(glmCalls[1][0].messages[1].content).toContain('[web-1] (2026-04-30) Senate schedules vote');
    expect(r.forecasters.find(f => f.provider === 'glm')?.searches).toEqual([{ query: 'Senate vote date SAFE Banking Act', hits: 1 }]);
  });

  it('caps searches per forecaster and never repeats a query', async () => {
    const asks = { p: 0.5, confidence: 'low', openQuestions: ['x'], search: 'same query', links: {} };
    scripted({ glm: [asks], kimi: [{ p: 0.5, openQuestions: [] }], google: [{ p: 0.5, openQuestions: [] }] });
    const search = jest.fn(async () => []);
    await runAgenticForecasters({ question: 'Q?', uncertainties: [Q], cards: CARDS, search });
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('pools with equal weights: a "high" confidence member no longer dominates', async () => {
    scripted({
      glm: [{ p: 0.2, confidence: 'high', openQuestions: [] }],
      kimi: [{ p: 0.8, confidence: 'low', openQuestions: [] }],
      google: [{ p: 0.5, confidence: 'low', openQuestions: [] }],
    });
    const r = await runAgenticForecasters({ question: 'Q?', uncertainties: [Q], cards: CARDS, search: async () => [] });
    expect(r.questionForecast?.probability).toBeCloseTo(0.5, 2);
    expect(voteWeight('high')).toBe(voteWeight('low'));
  });

  it('lets a confident consensus through the wider 2-98 % bounds', async () => {
    const hi = { p: 0.97, confidence: 'high', openQuestions: [] };
    scripted({ glm: [hi], kimi: [hi], google: [hi] });
    const r = await runAgenticForecasters({ question: 'Q?', uncertainties: [Q], cards: CARDS, search: async () => [] });
    expect(r.questionForecast?.probability).toBeCloseTo(0.97, 2);
  });
});

describe('forecast search cascade', () => {
  it('normalizes provider shapes and falls through empty or failing providers', async () => {
    expect(toSnippet({ title: 'T', content: 'C', link: 'u', published_date: '2026-11-30T10:00:00Z' }, 'tavily'))
      .toEqual({ title: 'T', snippet: 'C', url: 'u', date: '2026-11-30', provider: 'tavily' });
    const hits = await cascadeSearch('q', [
      { name: 'a', run: async () => { throw new Error('402'); } },
      { name: 'b', run: async () => [] },
      { name: 'c', run: async () => [{ title: 'hit', abstract: 'x' }] },
    ]);
    expect(hits).toHaveLength(1);
    expect(hits[0].provider).toBe('c');
    expect(formatSnippets('q', [])).toMatch(/none found/);
  });
});
