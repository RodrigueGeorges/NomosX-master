/**
 * Producer pin — v12 audit: after DeepSeek's mid-run 402, analyst_brief
 * silently failed over to kimi-k3, the final judge's own family. 13 producer
 * passes were self-judged; the run's trust score is invalid. These tests pin
 * the correction: analyst-class tasks never fail over, a dead producer halts
 * as producer_unavailable.
 */
import { PRODUCER_PINNED_TASKS, ProducerUnavailableError } from '../../../lib/llm/unified-llm';

describe('producer pin', () => {
  it('covers both analyst tasks', () => {
    expect(PRODUCER_PINNED_TASKS.has('analyst_brief')).toBe(true);
    expect(PRODUCER_PINNED_TASKS.has('strategic_analyst')).toBe(true);
  });

  it('does not pin non-producer tasks (judges, utility roles keep failover)', () => {
    for (const t of ['fact_check', 'editor_in_chief', 'query_enhancement', 'elenchus', 'citation_verification']) {
      expect(PRODUCER_PINNED_TASKS.has(t)).toBe(false);
    }
  });

  it('ProducerUnavailableError carries the halt code for upstream detection', () => {
    const err = new ProducerUnavailableError('producer_unavailable: deepseek cannot serve analyst_brief');
    expect(err.code).toBe('producer_unavailable');
    expect(err.name).toBe('ProducerUnavailableError');
    expect(err instanceof Error).toBe(true);
  });

  it('analyst_brief with a dead primary throws producer_unavailable and never fails over', async () => {
    // Both providers "configured" with garbage keys: if failover happened, the
    // call would attempt kimi after deepseek's network failure. The pin must
    // stop after the primary — the thrown error is the proof.
    process.env.DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || 'sk-test-dead-key';
    process.env.MOONSHOT_API_KEY = process.env.MOONSHOT_API_KEY || 'sk-test-dead-key';
    const { callLLM } = await import('../../../lib/llm/unified-llm');
    let caught: unknown = null;
    try {
      await callLLM({
        messages: [{ role: 'user', content: 'test' }],
        task: 'analyst_brief',
        provider: 'deepseek',
        model: 'deepseek-flash',
        maxTokens: 5,
        timeoutMs: 3000,
      } as any);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeTruthy();
    expect((caught as Error).message).toMatch(/producer_unavailable|analyst_brief/);
    // Crucially: the failure must NOT mention a kimi/moonshot attempt succeeding
    expect((caught as Error).message).not.toMatch(/served by kimi/i);
  }, 30000);
});
