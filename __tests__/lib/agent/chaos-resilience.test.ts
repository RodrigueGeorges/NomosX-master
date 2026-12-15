/**
 * A5 — Chaos tests: pipeline resilience when providers die.
 * Coverage level: the capability gate + jury quorum logic, driven by env.
 * (Full cassette-replay chaos runs are the heavier integration layer — these
 * tests pin the decision logic that must hold in every scenario.)
 */
import { computeCapabilityMatrix } from '../../../lib/agent/capability-matrix';
import { aggregateJury, selectJuryMembers, type BinaryJudgeResult } from '../../../lib/agent/binary-criteria-judge';

const FULL_KEYS = {
  ANTHROPIC_API_KEY: 'x', GLM_API_KEY: 'x', KIMI_API_KEY: 'x', DEEPSEEK_API_KEY: 'x',
  GOOGLE_API_KEY: 'x', GROQ_API_KEY: 'x', NVIDIA_API_KEY: 'x', CEREBRAS_API_KEY: 'x',
} as Record<string, string>;

function envWith(suspended: string, keys: Record<string, string> = FULL_KEYS) {
  return { ...keys, LLM_PRE_SUSPENDED: suspended } as never;
}

function validVote(family: string): BinaryJudgeResult {
  return {
    criteria: [{ id: 'falsifiable_thesis', label: 'x', passed: true, reason: 'ok' }] as never,
    passedCount: 1, total: 8, allPassed: false, costUsd: 0.001, judgeFamily: family, judgeProvider: family,
  };
}
function deadVote(family: string): BinaryJudgeResult {
  return { criteria: [], passedCount: 0, total: 8, allPassed: false, costUsd: 0, error: 'dead', judgeFamily: family, judgeProvider: family };
}

describe('A5 chaos — scénario 1: Anthropic mort', () => {
  it('le run est admis — les familles F/P restantes suffisent', () => {
    const m = computeCapabilityMatrix(envWith('openai,anthropic'));
    expect(m.verdict.ok).toBe(true);
    expect(m.producerPaths.length).toBeGreaterThan(0);
    expect(m.judgeFamilies.length).toBeGreaterThanOrEqual(3);
    expect(m.judgeFamilies).not.toContain('anthropic');
  });
});

describe('A5 chaos — scénario 2: tous les payants morts', () => {
  it('admis via gemini+freepool si google vit — dégradation explicite sinon', () => {
    const m = computeCapabilityMatrix(envWith('openai,anthropic,kimi,deepseek,glm'));
    // glm mort aussi: seuls google+freepool restent → moins de 3 familles juges
    // → le gate doit REFUSER explicitement, jamais démarrer un jury à 2.
    expect(m.verdict.ok).toBe(false);
    expect(m.verdict.reason).toMatch(/capability_insufficient|producer/);
  });
  it('mais avec glm vivant (payant partiel), admis', () => {
    const m = computeCapabilityMatrix(envWith('openai,anthropic,kimi,deepseek'));
    expect(m.verdict.ok).toBe(true);
  });
});

describe('A5 chaos — scénario 3: tous les distants morts, local seul', () => {
  it('refus producer_unavailable/capability avant toute dépense', () => {
    const m = computeCapabilityMatrix(envWith('openai,anthropic,kimi,deepseek,google,glm', {} as never));
    expect(m.verdict.ok).toBe(false);
    // aucune famille distante → rien ne produit
    expect(m.producerPaths.length).toBe(0);
  });
});

describe('A5 chaos — scénario 4: un juré meurt en plein vote', () => {
  it('substitution pré-vote: la réserve siège à sa place', () => {
    const sel = selectJuryMembers('glm', 3, ['glm', 'google', 'deepseek', 'freepool'], envWith('openai,anthropic,kimi,deepseek'));
    // glm exclu (producteur), deepseek mort → siègent google+freepool + rien d autre: 2 membres
    expect(sel.members).toContain('google');
    expect(sel.members).toContain('freepool');
    expect(sel.members).not.toContain('deepseek');
  });
  it('2 morts en vol sans réserve → jury_unavailable retriable, JAMAIS un verdict', () => {
    const agg = aggregateJury([validVote('google'), deadVote('glm'), deadVote('freepool')]);
    expect(agg.error).toMatch(/jury_unavailable/);
    expect(agg.criteria).toEqual([]);
  });
  it('INVARIANT CI: un jury sans quorum ne peut produire aucun critère passant', () => {
    // même avec un vote YES unique, aucun critère ne passe — publier sur
    // quorum insuffisant est structurellement impossible.
    const agg = aggregateJury([validVote('google'), deadVote('glm')]);
    expect(agg.criteria.every(c => !c.passed)).toBe(true);
    expect(agg.allPassed).toBe(false);
    expect(agg.error).toMatch(/jury_unavailable/);
  });
});
