import { aggregateJury, selectJuryMembers, selectJurySeats, DEFAULT_JURY_SEATS, type BinaryJudgeResult, type JurySeat } from '../../../lib/agent/binary-criteria-judge';

const ALL_IDS = ['falsifiable_thesis', 'scenario_probability', 'required_elements', 'ranked_sources', 'counter_evidence', 'conclusions_bounded', 'decision_ready', 'format_style'];
function validVote(family: string): BinaryJudgeResult {
  return {
    criteria: ALL_IDS.map(id => ({ id, label: 'x', passed: true, reason: 'ok' })) as never,
    passedCount: 8, total: 8, allPassed: true, costUsd: 0.001,
    judgeFamily: family, judgeProvider: family,
  };
}
/** v11 live case: partial erosion — genuine YES where the provider answered,
 *  errored criteria EXCLUDED (never counted as NO). */
function erodedVote(family: string, coveredIds: string[]): BinaryJudgeResult {
  return {
    criteria: coveredIds.map(id => ({ id, label: 'x', passed: true, reason: 'ok' })) as never,
    passedCount: coveredIds.length, total: 8, allPassed: false, costUsd: 0,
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

  it('cas 4 — érosion partielle v11: critères érodés exclus, jamais comptés NON', () => {
    // recouvrement partiel: 4 critères atteignent le quorum de 2 votes — verdict statuable
    const v1 = erodedVote('google', ['falsifiable_thesis', 'scenario_probability', 'required_elements', 'ranked_sources', 'counter_evidence']);
    const v2 = erodedVote('freepool', ['scenario_probability', 'required_elements', 'ranked_sources', 'counter_evidence', 'conclusions_bounded']);
    const agg = aggregateJury([v1, v2]);
    expect(agg.error).toBeUndefined(); // 4/8 critères à quorum = statuable
    // ranked_sources a 2 votes YES genuins → passe
    const ranked = agg.criteria.find(c => c.id === 'ranked_sources');
    expect(ranked?.passed).toBe(true);
    // falsifiable_thesis: 1 seul vote genuin → ne passe pas, mais la raison dit indisponible, PAS rejet
    const falsifiable = agg.criteria.find(c => c.id === 'falsifiable_thesis');
    expect(falsifiable?.passed).toBe(false);
    expect(falsifiable?.reason).toMatch(/single genuine verdict|unverifiable/);
    expect(falsifiable?.reason).not.toMatch(/0\/2 judges pass/);
    // format_style: 0 vote genuin → raison d indisponibilité explicite
    const format = agg.criteria.find(c => c.id === 'format_style');
    expect(format?.reason).toMatch(/no genuine verdict|unavailable/);
  });

  it('cas 5 — érosion totale dispersée: jury_unavailable même avec 2 jurés vivants', () => {
    // chaque juré ne couvre qu un critère différent → aucun critère n atteint 2 votes
    const v1 = erodedVote('google', ['falsifiable_thesis']);
    const v2 = erodedVote('freepool', ['scenario_probability']);
    const agg = aggregateJury([v1, v2]);
    expect(agg.error).toMatch(/jury_unavailable/);
    expect(agg.error).toMatch(/retriable/);
    expect(agg.criteria).toEqual([]);
  });
});

describe('jury independence vs producer family', () => {
  it('seating never includes the producer family provider', () => {
    for (const producer of ['deepseek', 'glm', 'google', 'anthropic', 'kimi'] as const) {
      const pool = ['deepseek', 'glm', 'google', 'freepool'] as never[];
      const sel = selectJuryMembers(producer as never, 3, pool, { GLM_API_KEY: 'x', DEEPSEEK_API_KEY: 'x', GOOGLE_API_KEY: 'x', GROQ_API_KEY: 'x' } as never);
      expect(sel.members).not.toContain(producer);
    }
  });

  it('a valid vote from the producer family is excluded — never counted (failover landing)', async () => {
    // A juror asked as glm can fail over along the chain and land on the
    // producer's own family: that vote is the producer judging itself.
    const { enforceJuryIndependence } = await import('../../../lib/agent/binary-criteria-judge');
    const votes = [validVote('deepseek'), validVote('glm'), validVote('google')];
    const enforced = enforceJuryIndependence(votes, 'deepseek' as never);
    const producer = enforced.find(v => (v.judgeFamily ?? '') === 'deepseek');
    expect(producer?.error).toMatch(/producer family/);
    expect(producer?.criteria.length).toBe(0);
    const others = enforced.filter(v => (v.judgeFamily ?? '') !== 'deepseek');
    expect(others.every(v => !v.error)).toBe(true);
    // Aggregation over enforced votes must not count the producer vote:
    const agg = aggregateJury(enforced);
    expect(agg.judgeProvider).toBe('jury(2/3)');
  });

  it('excluding the producer vote can break quorum — jury_unavailable, never a self-judged verdict', async () => {
    const { enforceJuryIndependence } = await import('../../../lib/agent/binary-criteria-judge');
    const votes = [validVote('deepseek'), validVote('glm'), deadVote('freepool')];
    const enforced = enforceJuryIndependence(votes, 'deepseek' as never);
    const agg = aggregateJury(enforced);
    expect(agg.error).toMatch(/jury_unavailable/);
    expect(agg.criteria.length).toBe(0);
  });
});

describe('jury seats — user directive 2026-12-15', () => {
  it('v13 regime: default seats are nemotron + qwen + minimax — never glm (producer), never deepseek (revoked), never kimi (final judge)', async () => {
    const { DEFAULT_JURY_SEATS, seatFamily } = await import('../../../lib/agent/binary-criteria-judge');
    const fams = DEFAULT_JURY_SEATS.map(s => seatFamily(s));
    expect(fams).not.toContain('deepseek');
    expect(fams).not.toContain('kimi');
    expect(fams).not.toContain('glm'); // glm is the PRODUCER now — a glm seat is self-judgment
    expect(new Set(fams).size).toBe(fams.length); // all distinct model families
    expect(fams).toEqual(expect.arrayContaining(['nemotron', 'qwen', 'minimax']));
    expect(DEFAULT_JURY_SEATS.length).toBe(3);
  });

  it('seat selection skips a seat whose model family is the producer — even pinned on a shared host', async () => {
    const { selectJurySeats } = await import('../../../lib/agent/binary-criteria-judge');
    const seats = [
      { provider: 'freepool' as never, forceEndpoint: 'nvidia', forceModel: 'deepseek-ai/deepseek-v4.1-flash', label: 'ds-on-nim' },
      { provider: 'glm' as never, label: 'glm-5.3' },
    ];
    const sel = selectJurySeats('deepseek' as never, 4, seats, { GLM_API_KEY: 'x', NVIDIA_API_KEY: 'x' } as never);
    expect(sel.seats.map(s => s.label)).toEqual(['glm-5.3']);
    expect(sel.substitutions.join(' ')).toMatch(/same family as producer/);
  });

  it('three seats on ONE host (nvidia) are independent when model families differ', async () => {
    const { selectJurySeats } = await import('../../../lib/agent/binary-criteria-judge');
    const seats = [
      { provider: 'freepool' as never, forceEndpoint: 'nvidia', forceModel: 'nvidia/nemotron-3-ultra-550b-a55b', label: 'nemotron' },
      { provider: 'freepool' as never, forceEndpoint: 'nvidia', forceModel: 'qwen/qwen4-35b-a3b', label: 'qwen' },
      { provider: 'freepool' as never, forceEndpoint: 'nvidia', forceModel: 'minimaxai/minimax-m3.1-flash', label: 'minimax' },
    ];
    const sel = selectJurySeats('deepseek' as never, 4, seats, { NVIDIA_API_KEY: 'x' } as never);
    expect(sel.seats.length).toBe(3);
  });

  it('qwen4 seat has thinking disabled (output budget goes to the answer)', async () => {
    const { DEFAULT_JURY_SEATS } = await import('../../../lib/agent/binary-criteria-judge');
    const qwen = DEFAULT_JURY_SEATS.find(s => s.label.includes('qwen'));
    expect(qwen?.disableThinking).toBe(true);
  });
});

describe('final judge independence', () => {
  it('final_judge routing is never the analyst family — static invariant on the routing table', async () => {
    // Pin the architectural rule: the final judge provider family must differ
    // from the analyst producer family, whatever the routing table evolves to.
    const src = require('fs').readFileSync(require('path').join(__dirname, '../../../lib/llm/unified-llm.ts'), 'utf-8');
    const analyst = src.match(/analyst_brief:\s*\{ provider: "(\w+)"/);
    const judge = src.match(/final_judge: \{ provider: "(\w+)"/);
    expect(analyst).toBeTruthy();
    expect(judge).toBeTruthy();
    expect(judge![1]).not.toBe(analyst![1]);
    // v13 explicit config: analyst glm-5.3, final judge kimi (directive 2026-12-19)
    expect(analyst![1]).toBe('glm');
    expect(judge![1]).toBe('kimi');
  });
});

describe('jury host concentration — user directive 2026-12-15', () => {
  const hostOf = (s: JurySeat) => s.forceEndpoint ?? s.provider;
  const maxPerHost = (seats: JurySeat[]) => {
    const counts = new Map<string, number>();
    for (const s of seats) counts.set(hostOf(s), (counts.get(hostOf(s)) ?? 0) + 1);
    return Math.max(...counts.values());
  };

  test('DEFAULT_JURY_SEATS: no more than two seats depend on the same host', () => {
    expect(maxPerHost(DEFAULT_JURY_SEATS)).toBeLessThanOrEqual(2);
  });

  test('selectJurySeats output: never more than two seats on one host, even with full keys', () => {
    const env = { NVIDIA_API_KEY: 'x', OPENROUTER_API_KEY: 'x', GLM_API_KEY: 'x', MOONSHOT_API_KEY: 'x' } as unknown as NodeJS.ProcessEnv;
    for (const size of [2, 3, 4]) {
      const sel = selectJurySeats('deepseek', size, DEFAULT_JURY_SEATS, env);
      expect(maxPerHost(sel.seats)).toBeLessThanOrEqual(2);
    }
  });

  test('nemotron rides openrouter, not nvidia (NIM deconcentration)', () => {
    const nemo = DEFAULT_JURY_SEATS.find(s => s.label.includes('nemotron'));
    expect(nemo?.forceEndpoint).toBe('openrouter');
    const nvidiaSeats = DEFAULT_JURY_SEATS.filter(s => s.forceEndpoint === 'nvidia');
    expect(nvidiaSeats.length).toBeLessThanOrEqual(2);
  });
});
