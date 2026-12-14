import { aggregateJury, selectJuryMembers, type BinaryJudgeResult } from '../../../lib/agent/binary-criteria-judge';

function validVote(family: string): BinaryJudgeResult {
  return {
    criteria: [
      { id: 'falsifiable_thesis', label: 'x', passed: true, reason: 'ok' },
      { id: 'scenario_probability', label: 'x', passed: true, reason: 'ok' },
    ] as never,
    passedCount: 2, total: 8, allPassed: false, costUsd: 0.001,
    judgeFamily: family, judgeProvider: family,
  };
}
function deadVote(family: string): BinaryJudgeResult {
  return { criteria: [], passedCount: 0, total: 8, allPassed: false, costUsd: 0, error: 'credit balance', judgeFamily: family, judgeProvider: family };
}

describe('jury quorum semantics', () => {
  it('cas 1 — 3 jurés vivants: verdicts comptés, pas d erreur', () => {
    const agg = aggregateJury([validVote('glm'), validVote('google'), validVote('deepseek')]);
    expect(agg.error).toBeUndefined();
    expect(agg.criteria.length).toBeGreaterThan(0);
    expect(agg.judgeProvider).toBe('jury(3/3)');
    const crit = agg.criteria.find(c => c.id === 'falsifiable_thesis');
    expect(crit?.passed).toBe(true);
  });

  it('cas 2 — 1 mort remplacé: la substitution siège AVANT le vote', () => {
    const env = {
      LLM_PRE_SUSPENDED: 'openai,anthropic',
      GLM_API_KEY: 'x', GOOGLE_API_KEY: 'x', DEEPSEEK_API_KEY: 'x', KIMI_API_KEY: 'x',
      NVIDIA_API_KEY: 'x',
    } as never;
    const sel = selectJuryMembers('kimi', 3, ['anthropic', 'google', 'glm', 'deepseek'], env);
    // anthropic mort → remplacé par le suivant disponible; kimi exclu (producteur)
    expect(sel.members).toEqual(['google', 'glm', 'deepseek']);
    expect(sel.substitutions.some(s => s.includes('anthropic'))).toBe(true);
    // le vote à 3 dont 1 mort en amont: avec 2 vivants le quorum tient
    const agg = aggregateJury([validVote('google'), validVote('glm'), deadVote('deepseek')]);
    expect(agg.error).toBeUndefined();
    expect(agg.criteria.length).toBeGreaterThan(0);
  });

  it('cas 3 — 2 morts sans réserve: jury_unavailable, JAMAIS un rejet', () => {
    const agg = aggregateJury([validVote('glm'), deadVote('google'), deadVote('deepseek')]);
    expect(agg.error).toMatch(/jury_unavailable/);
    expect(agg.error).toMatch(/retriable/);
    expect(agg.criteria).toEqual([]); // non-statué — aucun critère auto-échoué
    expect(agg.passedCount).toBe(0);
    // et sans aucune famille disponible:
    const env = { LLM_PRE_SUSPENDED: 'openai,anthropic,google,deepseek,glm,kimi' } as never;
    const sel = selectJuryMembers(undefined, 3, undefined, env);
    expect(sel.members).toEqual([]);
  });
});
