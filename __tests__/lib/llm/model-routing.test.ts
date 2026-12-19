/**
 * Model routing contract (plan §3):
 *  §3.1 judge ≠ producer — elenchus / critique / stress_test on a different
 *       family than the analyst producer (analyst_brief → kimi).
 *  §3.2 glm-5.3 off JSON tasks — the 7 structured-JSON tasks must not
 *       resolve to the always-thinking flagship that truncates JSON.
 *  §3.3 final judge — one Sonnet 5.5 call per candidate note.
 */
import { getProviderForTask, getModelForTask, type LLMTask } from '@/lib/llm/unified-llm';

describe('§3.1 judge ≠ producer', () => {
  const producerTasks: LLMTask[] = ['analyst_brief'];
  const judgeTasks: LLMTask[] = ['elenchus', 'critique', 'stress_test', 'fact_check', 'citation_verification'];

  it('every judge task routes to a different provider than the producer', () => {
    for (const judge of judgeTasks) {
      for (const producer of producerTasks) {
        expect(getProviderForTask(judge)).not.toBe(getProviderForTask(producer));
      }
    }
  });

  it('contre-analyse judges land off the producer family (v13 regime 2026-12-19)', () => {
    // glm is the PRODUCER now — elenchus/stress_test sit on google, never glm.
    for (const t of ['elenchus', 'stress_test', 'critique'] as LLMTask[]) {
      expect(getProviderForTask(t)).not.toBe(getProviderForTask('analyst_brief'));
      expect(getProviderForTask(t)).not.toBe('glm');
    }
  });
});

describe('§3.2 glm-5.3 off JSON tasks', () => {
  const jsonTasks: LLMTask[] = [
    'editorial_arbiter', 'auto_revision', 'structural_editor', 'meta_analysis',
    'strategic_analyst', 'harvard_council', 'primary_data_synthesis',
  ];

  it('non-analyst JSON tasks never resolve to glm-5.3 (thinking not disableable there)', () => {
    const nonAnalyst = jsonTasks.filter(t => t !== 'strategic_analyst');
    for (const t of nonAnalyst) {
      expect(getModelForTask(t)).not.toMatch(/glm-5\.3/);
    }
  });

  it('v13: analyst tasks ARE glm-5.3 by directive — jsonMode mitigated by reasoning_effort=low + 12k floor (3/3 probe-validated)', () => {
    // directive 2026-12-19: the analyst is glm-5.3 pinned. The jsonMode thinking
    // burn is controlled at the provider layer (glmAlwaysThinks branch), verified
    // live on 3/3 valid JSON outputs before the run — scripts/glm-json-probe.mts.
    expect(getModelForTask('strategic_analyst')).toBe('glm-5.3');
    expect(getProviderForTask('strategic_analyst')).toBe('glm');
    expect(getModelForTask('analyst_brief')).toBe('glm-5.3');
    // the rest of the glm JSON tier stays on 5.2 (thinking fully disableable)
    const glmJsonTasks = jsonTasks.filter(t => t !== 'strategic_analyst');
    for (const t of glmJsonTasks) {
      expect(getModelForTask(t)).toBe('glm-5.2');
    }
  });
});

describe('§3.3 final judge', () => {
  it('final_judge routes to kimi — explicit config, never a fallback (user directive 2026-12-15)', () => {
    // Kimi K3.1 Pro by explicit choice; anthropic is NOT preferred even when
    // credits return — and the analyst being deepseek keeps judge ≠ producer.
    expect(getProviderForTask('final_judge')).toBe('kimi');
    expect(getProviderForTask('final_judge')).not.toBe(getProviderForTask('analyst_brief'));
  });
});

describe('judge independence on the EFFECTIVE chain (prod 2026-11-30: deepseek suspended → judges ran on kimi)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { applyJudgeIndependence, JUDGE_TASKS } = require('@/lib/llm/unified-llm');

  it('strips the producer provider from every judge chain when the assigned judge is down', () => {
    // analyst is glm (v13 directive) → glm is stripped from judge chains.
    for (const t of ['elenchus', 'stress_test', 'fact_check', 'citation_verification'] as LLMTask[]) {
      expect(JUDGE_TASKS.has(t)).toBe(true);
      expect(applyJudgeIndependence(t, undefined, ['deepseek', 'glm', 'freepool'])).toEqual(['deepseek', 'freepool']);
      expect(applyJudgeIndependence(t, undefined, ['kimi', 'glm', 'freepool'])).toEqual(['kimi', 'freepool']);
    }
  });

  it('final judge never lands on the producer family through failover', () => {
    // producer is glm — a chain containing it must see it stripped.
    expect(applyJudgeIndependence('final_judge', undefined, ['kimi', 'deepseek', 'glm'])).not.toContain('glm');
    expect(applyJudgeIndependence('final_judge', undefined, ['kimi', 'deepseek', 'glm'])[0]).toBe('kimi');
  });

  it('honours a declared producer family', () => {
    expect(applyJudgeIndependence('fact_check', 'glm', ['glm', 'deepseek', 'kimi'])).toEqual(['deepseek', 'kimi']);
  });

  it('never empties the chain and leaves producer tasks alone', () => {
    expect(applyJudgeIndependence('elenchus', undefined, ['kimi'])).toEqual(['kimi']);
    expect(applyJudgeIndependence('analyst_brief', undefined, ['kimi', 'glm'])).toEqual(['kimi', 'glm']);
  });
});

describe('Claude 5 thinking contract', () => {
  it('uses the thinking-off value supported by each Claude 5 model', async () => {
    const { anthropicThinkingParam } = await import('@/lib/llm/unified-llm');
    expect(anthropicThinkingParam('claude-sonnet-5-5', true, false)).toEqual({ thinking: { type: 'between_tools' } });
    expect(anthropicThinkingParam('claude-sonnet-5', true, false)).toEqual({ thinking: { type: 'disabled' } });
    expect(anthropicThinkingParam('claude-opus-5', true, false)).toEqual({ thinking: { type: 'disabled' } });
    expect(anthropicThinkingParam('claude-opus-5-5', true, false)).toEqual({});
    expect(anthropicThinkingParam('claude-sonnet-5-5', true, true)).toEqual({});
    expect(anthropicThinkingParam('claude-sonnet-5-5', false, false)).toEqual({});
  });
});
