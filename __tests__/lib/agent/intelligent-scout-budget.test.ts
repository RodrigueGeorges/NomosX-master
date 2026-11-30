/**
 * Hard total budget on the intelligent scout. Prod 2026-11-30: this step
 * alone ran 8, 10, 16 and 27.5 minutes — its loop budget was only checked
 * between calls and the lens-agent/self-fetch phase had no bound at all.
 */
jest.mock('@/lib/llm/unified-llm', () => ({
  callLLM: jest.fn(async () => ({
    content: JSON.stringify({
      lenses: ['core', 'contrarian', 'scenario'].map(type => ({
        type, queries: [`${type} q1`, `${type} q2`], providers: ['openalex'], maxSources: 10, priority: 0.8,
      })),
    }),
    costUsd: 0,
  })),
}));

import { runIntelligentScout } from '@/lib/agent/intelligent-scout';

const SLOW_MS = 4_000;
const slowSearch = jest.fn((q: string) => new Promise<Array<{ id: string; title: string; provider: string }>>(resolve =>
  setTimeout(() => resolve([{ id: `s:${q}`, title: `Source for ${q}`, provider: 'openalex' }]), SLOW_MS)));

describe('intelligent scout hard budget', () => {
  const prior = { ...process.env };
  afterEach(() => { process.env = { ...prior }; slowSearch.mockClear(); });

  it('returns at the budget even when every provider call is slower than it', async () => {
    process.env.INTELLIGENT_SCOUT_TOTAL_BUDGET_MS = '300';
    const t0 = Date.now();
    const result = await runIntelligentScout('Will X happen by 2027?', 'general', 'brief', slowSearch as never);
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(SLOW_MS);       // did not wait for a single slow call
    expect(result.budgetCuts).toBeGreaterThan(0); // and says so
    expect(result.allSources).toEqual([]);
  }, 15_000);

  it('does not cut calls that finish inside the budget', async () => {
    process.env.INTELLIGENT_SCOUT_TOTAL_BUDGET_MS = '20000';
    const fast = jest.fn(async (q: string) => [{ id: `s:${q}`, title: `Source for ${q}`, provider: 'openalex', abstract: 'x'.repeat(300), year: 2026 }]);
    const result = await runIntelligentScout('Will X happen by 2027?', 'general', 'brief', fast as never);
    expect(result.budgetCuts).toBe(0);
    expect(fast).toHaveBeenCalled();
  }, 30_000);
});
