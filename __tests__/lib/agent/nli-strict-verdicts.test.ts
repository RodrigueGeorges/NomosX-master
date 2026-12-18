/**
 * Strict NLI verdicts — the review of PR #60 found the fallback paths served
 * lenient verdicts: a broken local model converted into soft passes. Rules:
 *  - any fallback verdict (embedding/lexical) is UNVERIFIED → unsupported
 *  - neutral is ALWAYS unsupported (the source does not establish the claim)
 *  - past 5% fallback pairs in a run (min 20), hard stop capability_insufficient
 */
import {
  nliToGroundingVerdict,
  nliToCitationVerdict,
  resetNLIRunCounters,
  nliRunFallbackStats,
  NLICapabilityError,
  type NLIClassification,
} from '../../../lib/agent/nli-engine';

const nli = (over: Partial<NLIClassification>): NLIClassification => ({
  verdict: 'entailment',
  confidence: 0.9,
  scores: { entailment: 0.9, neutral: 0.05, contradiction: 0.05 },
  source: 'local-nli',
  ...over,
});

describe('nliToGroundingVerdict — strict', () => {
  it('fallback entailment at high confidence is unsupported, never supported', () => {
    expect(nliToGroundingVerdict(nli({ source: 'embedding-fallback', confidence: 0.95 }))).toBe('unsupported');
  });

  it('fallback contradiction is unsupported too — trusting it would mean trusting the fallback', () => {
    expect(nliToGroundingVerdict(nli({ source: 'embedding-fallback', verdict: 'contradiction' }))).toBe('unsupported');
  });

  it('local neutral is ALWAYS unsupported — no partial band', () => {
    expect(nliToGroundingVerdict(nli({ verdict: 'neutral', confidence: 0.3 }))).toBe('unsupported');
    expect(nliToGroundingVerdict(nli({ verdict: 'neutral', confidence: 0.6 }))).toBe('unsupported');
    expect(nliToGroundingVerdict(nli({ verdict: 'neutral', confidence: 0.9 }))).toBe('unsupported');
  });

  it('local entailment keeps the confidence ladder', () => {
    expect(nliToGroundingVerdict(nli({ confidence: 0.8 }))).toBe('supported');
    expect(nliToGroundingVerdict(nli({ confidence: 0.5 }))).toBe('partial');
    expect(nliToGroundingVerdict(nli({ confidence: 0.3 }))).toBe('unsupported');
  });

  it('local contradiction is contradicted', () => {
    expect(nliToGroundingVerdict(nli({ verdict: 'contradiction' }))).toBe('contradicted');
  });
});

describe('nliToCitationVerdict — strict', () => {
  it('fallback is unverifiable — never counted as supported downstream', () => {
    expect(nliToCitationVerdict(nli({ source: 'embedding-fallback' }))).toBe('unverifiable');
  });

  it('local neutral is unsupported', () => {
    expect(nliToCitationVerdict(nli({ verdict: 'neutral', confidence: 0.5 }))).toBe('unsupported');
    expect(nliToCitationVerdict(nli({ verdict: 'neutral', confidence: 0.9 }))).toBe('unsupported');
  });
});

describe('run-level fallback accounting', () => {
  it('hard-stops as capability_insufficient past 5% fallback after 20 pairs', async () => {
    resetNLIRunCounters();
    const { classifyNLI } = await import('../../../lib/agent/nli-engine');
    // force the fallback path: classifyNLI with empty source content short-
    // circuits to a fallback verdict without touching the local model
    let threw: Error | null = null;
    for (let i = 0; i < 21; i++) {
      try {
        await classifyNLI(`claim number ${i} with enough words`, '');
      } catch (e) {
        threw = e as Error;
        break;
      }
    }
    expect(threw).toBeInstanceOf(NLICapabilityError);
    expect(threw!.message).toMatch(/capability_insufficient/);
    const stats = nliRunFallbackStats();
    expect(stats.fallbackRate).toBeGreaterThan(0.05);
    resetNLIRunCounters();
  });

  it('does not throw below the minimum sample size', async () => {
    resetNLIRunCounters();
    const { classifyNLI } = await import('../../../lib/agent/nli-engine');
    for (let i = 0; i < 19; i++) {
      await classifyNLI(`claim number ${i} with enough words`, '');
    }
    expect(nliRunFallbackStats().pairs).toBe(19);
    resetNLIRunCounters();
  });
});
