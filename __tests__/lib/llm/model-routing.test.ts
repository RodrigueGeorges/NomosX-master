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
