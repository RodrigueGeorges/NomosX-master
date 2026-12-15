jest.mock('@/lib/llm/unified-llm', () => ({ callLLM: jest.fn() }));
import { callLLM } from '@/lib/llm/unified-llm';
import { checkRenderedContract } from '@/lib/agent/editorial-contract';
import { aggregateJury, dedupeJurors, juryProviders, judgeBinaryCriteriaJury, CRITERIA_LABELS, CRITERIA_GUIDANCE, type BinaryJudgeResult } from '@/lib/agent/binary-criteria-judge';
import { renderActorMap } from '@/lib/agent/position-first-renderer';

const ACTORS = [
  { actor: 'UNHCR', stake: 'Keep the non-refoulement norm', leverage: 'Funding conditionality', position: 'opposes', commitment: 'binding — 1951 Convention [SRC-3]' },
  { actor: 'Rwanda', stake: 'Transfer revenue', leverage: 'Reception capacity', position: 'supports', commitment: 'non-binding MoU' },
  { actor: 'UK Home Office', stake: 'Lower arrivals', leverage: 'Legislation', position: 'supports', commitment: 'binding — 2024 Act' },
];

const FULL_NOTE = `<html><head><style>.a{font-weight:700}</style></head><body>
<section class="nx-block in-brief key-judgments"><p class="bottom-line">We assess a 62% probability that two UN agencies suspend implementation support by Q3 2027.</p></section>
<section class="nx-block anchoring"><p>Base rate: 3 of 11 comparable suspensions since 2000; spending fell 18% and 2.4 million people moved, 40% of budgets.</p></section>
${renderActorMap(ACTORS, 10)}
<section class="nx-block rejected-alternatives"><p>${'A reversal driven by a court ruling remains possible but requires a supreme court reversal of the 2024 Act. '.repeat(2)}</p></section>
<section class="nx-block what-to-watch"><span class="signal-tag">UNHCR board vote</span><span class="signal-tag">Rwanda budget line</span></section>
<section class="nx-block recommendations"><p>Ministries should condition the next transfer tranche on monitoring access and prepare a fallback reception plan before Q2 2027.</p></section>
</body></html>`;

describe('rendered editorial contract (radar run 2026-12-02)', () => {
  it('finds all seven elements on a complete note', () => {
    const r = checkRenderedContract(FULL_NOTE);
    expect(r.missing).toEqual([]);
  });

  it('flags the actor map as missing when no actor section is rendered, even if actors are named in prose', () => {
    const noMap = FULL_NOTE.replace(/<section class="nx-block actor-map">[\s\S]*?<\/section>/, '<p>The government and UNHCR disagree.</p>');
    expect(checkRenderedContract(noMap).missing).toContain('actor_map');
  });

  it('does not take a declared absence for a base rate (pilot note 2026-09-29)', () => {
    const none = FULL_NOTE.replace('Base rate: 3 of 11 comparable suspensions since 2000;', 'Base rate context: No defensible numerical base rate is available.');
    expect(checkRenderedContract(none).missing).toContain('base_rate');
  });

  it('renders nothing for a thin actor map', () => {
    expect(renderActorMap([{ actor: 'X', stake: '', leverage: '' }], 5)).toBe('');
    expect(renderActorMap('nope', 5)).toBe('');
  });
});

describe('binary judge expert guidance and jury', () => {
  const vote = (pass: Record<string, boolean>, extra: Partial<BinaryJudgeResult> = {}): BinaryJudgeResult => ({
    criteria: Object.keys(CRITERIA_LABELS).map(id => ({ id, label: id, passed: pass[id] ?? true, reason: `r-${id}` })),
    passedCount: 0, total: 8, allPassed: false, costUsd: 0.01, ...extra,
  });

  it('has guidance for every criterion', () => {
    for (const id of Object.keys(CRITERIA_LABELS)) expect(CRITERIA_GUIDANCE[id]?.length).toBeGreaterThan(40);
  });

  it('never seats the producer family', () => {
    expect(juryProviders('deepseek')).toEqual(['google', 'anthropic', 'glm']);
  });

  it('takes a per-criterion majority and fails closed below two valid votes', () => {
    const r = aggregateJury([vote({ decision_ready: false }), vote({}), vote({ decision_ready: false })]);
    expect(r.criteria.find(c => c.id === 'decision_ready')?.passed).toBe(false);
    expect(r.criteria.find(c => c.id === 'format_style')?.passed).toBe(true);
    expect(r.costUsd).toBeCloseTo(0.03);
    const degraded = aggregateJury([vote({}), vote({}, { error: 'timeout', criteria: [] })]);
    expect(degraded.allPassed).toBe(false);
    expect(degraded.error).toMatch(/jury_unavailable/);
  });

  it('drops a second vote from the same effective family (failover collision)', () => {
    const a = vote({}, { judgeFamily: 'deepseek' });
    const b = vote({}, { judgeFamily: 'deepseek' });
    const c = vote({}, { judgeFamily: 'google' });
    const d = dedupeJurors([a, b, c]);
    expect(d[1].error).toMatch(/duplicate juror family/);
    expect(aggregateJury(d).judgeProvider).toBe('jury(2/3)');
  });

  it('reads the jury pool from NOMOSX_JUDGE_POOL', () => {
    process.env.NOMOSX_JUDGE_POOL = 'deepseek,google,glm';
    expect(juryProviders('kimi')).toEqual(['deepseek', 'google', 'glm']);
    delete process.env.NOMOSX_JUDGE_POOL;
  });

  it('seats only available jurors and runs mono-criterion calls with the guidance in the prompt', async () => {
    // Jury seating is availability-checked pre-vote (Lot A3): jurors without
    // a key in env are substituted out before the vote.
    const savedEnv = { ...process.env };
    process.env.DEEPSEEK_API_KEY = 'test';
    process.env.GOOGLE_API_KEY = 'test';
    process.env.ANTHROPIC_API_KEY = 'test';
    delete process.env.NVIDIA_API_KEY;
    delete process.env.KIMI_API_KEY;
    // empty string — the default pre-suspension is 'anthropic,google' (credit-dead
    // in production); this test pins the seating mechanics, not production availability
    process.env.LLM_PRE_SUSPENDED = '';
    try {
      (callLLM as jest.Mock).mockReset().mockImplementation(async (req: { provider: string }) => ({
        // mono-criterion format: verdict as first token (A4)
        content: 'YES — ok',
        costUsd: 0.01, family: req.provider, provider: req.provider,
      }));
      const r = await judgeBinaryCriteriaJury({ html: FULL_NOTE, question: 'Q?', producerFamily: 'glm' });
      const calls = (callLLM as jest.Mock).mock.calls.map(c => c[0]);
      // mono mode (default): 8 criteria × 3 jurors, each call pinned to its juror
      const seated = [...new Set(calls.map(c => c.provider))].sort();
      expect(seated).toEqual(['anthropic', 'deepseek', 'google'].sort());
      expect(calls.length).toBeGreaterThanOrEqual(24);
      expect(calls[0].messages[1].content).toContain('GUIDANCE:');
      expect(calls[0].traceName).toMatch(/^judge_criterion:/);
      expect(r.members.length).toBe(3);
    } finally {
      process.env = savedEnv;
    }
  });
});
