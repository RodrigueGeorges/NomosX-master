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

  it('contre-analyse judges land on deepseek', () => {
    expect(getProviderForTask('elenchus')).toBe('deepseek');
    expect(getProviderForTask('stress_test')).toBe('deepseek');
    expect(getProviderForTask('critique')).toBe('deepseek');
  });
});

describe('§3.2 glm-5.3 off JSON tasks', () => {
  const jsonTasks: LLMTask[] = [
    'editorial_arbiter', 'auto_revision', 'structural_editor', 'meta_analysis',
    'strategic_analyst', 'harvard_council', 'primary_data_synthesis',
  ];

  it('no JSON-producing task resolves to glm-5.3', () => {
    for (const t of jsonTasks) {
      expect(getModelForTask(t)).not.toMatch(/glm-5\.3/);
    }
  });

  it('JSON tasks resolve to glm-5.2 (thinking disableable)', () => {
    for (const t of jsonTasks) {
      expect(getModelForTask(t)).toBe('glm-5.2');
    }
  });
});

describe('§3.3 final judge', () => {
  it('final_judge routes to anthropic sonnet 5.5', () => {
    expect(getProviderForTask('final_judge')).toBe('anthropic');
    expect(getModelForTask('final_judge')).toBe('claude-sonnet-5-5');
  });
});

describe('judge independence on the EFFECTIVE chain (prod 2026-11-30: deepseek suspended → judges ran on kimi)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { applyJudgeIndependence, JUDGE_TASKS } = require('@/lib/llm/unified-llm');

  it('strips the producer provider from every judge chain when the assigned judge is down', () => {
    // deepseek down → cross-family chain starts with kimi (the analyst)
    for (const t of ['elenchus', 'stress_test', 'fact_check', 'citation_verification'] as LLMTask[]) {
      expect(JUDGE_TASKS.has(t)).toBe(true);
      expect(applyJudgeIndependence(t, undefined, ['kimi', 'glm', 'freepool'])).toEqual(['glm', 'freepool']);
    }
  });

  it('final judge falls to a non-producer family when anthropic is unavailable', () => {
    expect(applyJudgeIndependence('final_judge', undefined, ['kimi', 'deepseek', 'glm'])[0]).toBe('deepseek');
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
