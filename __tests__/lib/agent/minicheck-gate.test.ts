/**
 * minicheck_support gate — the three leak regressions (review PR #60):
 *  1. unverified claims (failed batches / short counts) count as unsupported
 *     and coverageComplete === false fails the check;
 *  2. claims skipped for lack of a document are unverifiable — unsupported,
 *     in the denominator (pipeline-side ratio — here we verify the gate
 *     trusts the recorded ratio and the coverage flag);
 *  3. NOMOSX_MINICHECK=1 with NO minicheckPublished reaching the gate fails
 *     minicheck_support instead of skipping it.
 */
import { evaluatePublicationGate } from '@/lib/agent/publication-gate';

const SOURCE_IDS = Array.from({ length: 20 }, (_, i) => `src-${i + 1}`);
const HTML = `<article><p>${Array.from({ length: 140 }, (_, i) =>
  `Sentence ${i + 1} reports a documented development in the region <sup class="cite"><a href="#ref-${(i % 20) + 1}">${(i % 20) + 1}</a></sup>.`
).join(' ')}</p></article>`;

const BASE_INPUT = {
  format: 'brief',
  html: HTML,
  sourceIds: SOURCE_IDS,
  trustScore: 80,
  qualityScore: 72,
  citationCoverage: 0.9,
  devilsAdvocateScore: 62,
  fatalChallenges: 0,
};

describe('evaluatePublicationGate — minicheck_support', () => {
  const savedEnv = process.env.NOMOSX_MINICHECK;
  afterEach(() => {
    if (savedEnv === undefined) delete process.env.NOMOSX_MINICHECK;
    else process.env.NOMOSX_MINICHECK = savedEnv;
  });

  it('passes when coverage is complete and the ratio is under the cap', () => {
    delete process.env.NOMOSX_MINICHECK;
    const g = evaluatePublicationGate({
      ...BASE_INPUT,
      minicheckPublished: {
        checked: 40, supported: 38, not_supported: 1, unclear: 1,
        unverified: 0, unverifiableNoDoc: 0,
        unsupportedRatio: 0.05, coverageComplete: true, maxUnsupportedRatio: 0.1,
      },
    });
    const c = g.checks.find(c => c.checkType === 'minicheck_support');
    expect(c?.passed).toBe(true);
  });

  it('fails when coverage is incomplete even with a good ratio — unjudged claims cannot certify', () => {
    const g = evaluatePublicationGate({
      ...BASE_INPUT,
      minicheckPublished: {
        checked: 30, supported: 30, not_supported: 0, unclear: 0,
        unverified: 10, unsupportedRatio: 0.0, coverageComplete: false, maxUnsupportedRatio: 0.1,
      },
    });
    const c = g.checks.find(c => c.checkType === 'minicheck_support');
    expect(c?.passed).toBe(false);
    expect(c?.details).toContain('coverage incomplete');
    expect(g.decision).toBe('hold');
  });

  it('fails closed when the ratio folds unverified/unverifiable claims over the cap', () => {
    const g = evaluatePublicationGate({
      ...BASE_INPUT,
      minicheckPublished: {
        checked: 40, supported: 30, not_supported: 2, unclear: 1,
        unverified: 3, unverifiableNoDoc: 2,
        // (2+1+3+2)/(40+3+2) = 8/45 ≈ 0.178 — over the 0.1 cap
        unsupportedRatio: 0.178, coverageComplete: true, maxUnsupportedRatio: 0.1,
      },
    });
    const c = g.checks.find(c => c.checkType === 'minicheck_support');
    expect(c?.passed).toBe(false);
  });

  it('fails closed when the verifier is unavailable', () => {
    const g = evaluatePublicationGate({
      ...BASE_INPUT,
      minicheckPublished: { unavailable: true },
    });
    const c = g.checks.find(c => c.checkType === 'minicheck_support');
    expect(c?.passed).toBe(false);
    expect(g.decision).toBe('hold');
  });

  it('NOMOSX_MINICHECK=1 with no verification reaching the gate → fails instead of skipping', () => {
    process.env.NOMOSX_MINICHECK = '1';
    const g = evaluatePublicationGate({ ...BASE_INPUT });
    const c = g.checks.find(c => c.checkType === 'minicheck_support');
    expect(c).toBeDefined();
    expect(c?.passed).toBe(false);
    expect(c?.details).toContain('fail-closed');
    expect(g.decision).toBe('hold');
  });

  it('no check at all when MiniCheck is disabled and absent (fail-open by design)', () => {
    delete process.env.NOMOSX_MINICHECK;
    const g = evaluatePublicationGate({ ...BASE_INPUT });
    expect(g.checks.some(c => c.checkType === 'minicheck_support')).toBe(false);
  });
});
