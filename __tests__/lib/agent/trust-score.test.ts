/**
 * Canonical trust score — single arithmetic site shared by evaluators-trust
 * and the quality-loop re-score. Regression: the loop's blend omitted the
 * criticPanel/editorial-floor vetoes and used different weights, so a
 * panel-vetoed artifact could be re-inflated past its cap post-repair.
 */
import { computeTrustScore, countDistinctCitedSources, rescoreTrustFromStats } from '@/lib/agent/pipeline-steps/trust-score';

const HEALTHY = {
  citationCoverage: 0.9, groundedness: 0.85, factIntegrity: 90, nliIntegrity: 85,
  sourceCheckIntegrity: 90, diversityScore: 90, avgQuality: 75, criticScore: 70,
};

describe('computeTrustScore — canonical blend', () => {
  it('produces a high score for a healthy artifact', () => {
    const { score, vetoes } = computeTrustScore(HEALTHY);
    expect(score).toBeGreaterThanOrEqual(70);
    expect(vetoes).toHaveLength(0);
  });

  it('weights groundedness over citation volume (P1-D rebalance)', () => {
    // Equal −0.3 deltas: groundedness (22w) must cost more than coverage (15w).
    const minusCoverage = computeTrustScore({ ...HEALTHY, citationCoverage: 0.6 });
    const minusGrounding = computeTrustScore({ ...HEALTHY, groundedness: 0.55 });
    expect(minusCoverage.score).toBeGreaterThan(minusGrounding.score);
  });

  it('retraction caps at 50 even on a healthy blend', () => {
    const { score, vetoes } = computeTrustScore(HEALTHY, { retracted: 2 });
    expect(score).toBeLessThanOrEqual(50);
    expect(vetoes.some(v => v.includes('retraction'))).toBe(true);
  });

  it('criticPanel veto caps at 55 — the path the old loop bypassed', () => {
    const { score } = computeTrustScore(HEALTHY, { criticPanelVeto: true, criticPanelVetoReasons: ['mustFix: unresolved contradiction'] });
    expect(score).toBeLessThanOrEqual(55);
  });

  it('editorial floor caps at 60 for panel editorial ≤ 4', () => {
    const { score } = computeTrustScore(HEALTHY, { editorialScore: 3 });
    expect(score).toBeLessThanOrEqual(60);
    // 0 / missing is not a floor trigger (no panel editorial dimension).
    expect(computeTrustScore(HEALTHY, { editorialScore: 0 }).score).toBeGreaterThan(60);
  });

  it('critic reject verdict caps at 50; hard veto (<10) caps at 40', () => {
    expect(computeTrustScore(HEALTHY, { criticVerdict: 'reject' }).score).toBeLessThanOrEqual(50);
    expect(computeTrustScore({ ...HEALTHY, criticScore: 5 }).score).toBeLessThanOrEqual(40);
  });

  it('quality floor lifts a decent artifact to 60 but grounding veto still caps', () => {
    const floored = computeTrustScore({ ...HEALTHY, groundedness: 0.5, criticScore: null, avgQuality: 85 });
    expect(floored.score).toBeGreaterThanOrEqual(60);
    const vetoed = computeTrustScore({ ...HEALTHY, groundedness: 0.10, criticScore: null, avgQuality: 85 });
    expect(vetoed.score).toBeLessThanOrEqual(45);
  });
});

describe('fact-integrity veto — fatal discrepancies must cap, not just weigh 12pts', () => {
  it('integrity 25% + 11 fatal discrepancies caps at 55 (live regression: shipped at 82)', () => {
    const { score, vetoes } = computeTrustScore({ ...HEALTHY, factIntegrity: 25 }, { factFatal: 11 });
    expect(score).toBeLessThanOrEqual(55);
    expect(vetoes.some(v => v.includes('fact integrity veto'))).toBe(true);
  });

  it('no fact veto when factFatal is 0 even at low integrity', () => {
    const { vetoes } = computeTrustScore({ ...HEALTHY, factIntegrity: 25 }, { factFatal: 0 });
    expect(vetoes.some(v => v.includes('fact integrity veto'))).toBe(false);
  });

  it('Lot 4: fatals cap at 55 regardless of integrity (honest scores)', () => {
    const { score, vetoes } = computeTrustScore({ ...HEALTHY, factIntegrity: 60 }, { factFatal: 2 });
    expect(score).toBeLessThanOrEqual(55);
    expect(vetoes.some(v => v.includes('fact integrity veto'))).toBe(true);
  });

  it('Lot 4: measured integrity <85% caps at 65', () => {
    const { score, vetoes } = computeTrustScore({ ...HEALTHY, factIntegrity: 80 }, { factFatal: 0, factIntegritySub85: true });
    expect(score).toBeLessThanOrEqual(65);
    expect(vetoes.some(v => v.includes('fact integrity cap'))).toBe(true);
  });

  it('Lot 4: unmeasured integrity does not trigger the 65 cap', () => {
    const { score, vetoes } = computeTrustScore({ ...HEALTHY, factIntegrity: 80 }, { factFatal: 0 });
    expect(vetoes.some(v => v.includes('fact integrity cap'))).toBe(false);
    expect(score).toBeGreaterThan(65);
  });
});

describe('evidence-independence veto — collapsed citation clusters cap at 55', () => {
  it('collapsed + ≥4 cited sources caps at 55 even on a healthy blend', () => {
    const { score, vetoes } = computeTrustScore(HEALTHY, {
      evidenceIndependence: 'collapsed', evidenceCitedCount: 12,
    });
    expect(score).toBeLessThanOrEqual(55);
    expect(vetoes.some(v => v.includes('evidence independence veto'))).toBe(true);
  });

  it('no veto on thin or independent verdicts', () => {
    for (const verdict of ['thin', 'independent'] as const) {
      const { vetoes } = computeTrustScore(HEALTHY, {
        evidenceIndependence: verdict, evidenceCitedCount: 12,
      });
      expect(vetoes.some(v => v.includes('evidence independence'))).toBe(false);
    }
  });

  it('collapsed with <4 cited sources does not veto (thin-but-honest brief)', () => {
    const { vetoes } = computeTrustScore(HEALTHY, {
      evidenceIndependence: 'collapsed', evidenceCitedCount: 3,
    });
    expect(vetoes.some(v => v.includes('evidence independence'))).toBe(false);
  });

  it('veto applies after the quality floor — floor cannot override it', () => {
    const floored = { ...HEALTHY, avgQuality: 90, citationCoverage: 0.8 };
    const { score } = computeTrustScore(floored, {
      evidenceIndependence: 'collapsed', evidenceCitedCount: 10,
    });
    expect(score).toBeLessThanOrEqual(55);
  });
});

describe('rescoreTrustFromStats — coverage override for the veto-bound probe', () => {
  const sources = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, provider: `p${i % 4}`, qualityScore: 70 }));
  const html = '<p>[SRC-1] [SRC-2]</p>';
  const evaluated = { claimGrounding: { groundedness: 75 }, factChecker: { integrityScore: 90 }, citationVerifier: { integrity: 90 }, critic: { overallScore: 70 } };

  it('measured coverage is low on a 2-citation HTML; override reports full coverage', () => {
    const measured = rescoreTrustFromStats(evaluated, html, sources);
    const optimistic = rescoreTrustFromStats(evaluated, html, sources, { citationCoverage: 1, groundedness: 1 });
    expect(optimistic.score).toBeGreaterThan(measured.score);
  });

  it('vetoes survive the optimistic probe — critic reject still caps at 50', () => {
    const stats = { critic: { verdict: 'reject', overallScore: 28 } };
    const optimistic = rescoreTrustFromStats(stats, html, sources, { citationCoverage: 1, groundedness: 1 });
    expect(optimistic.score).toBeLessThanOrEqual(50);
    expect(optimistic.vetoes.some(v => v.includes('critic reject'))).toBe(true);
  });
});

describe('a note nobody evaluated', () => {
  const sources = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, provider: `p${i % 8}`, qualityScore: 70 }));
  const html = sources.map((_, i) => `<p>x [SRC-${i + 1}]</p>`).join('');
  const all = { claimGrounding: { groundedness: 90 }, factChecker: { integrityScore: 95 }, citationVerifier: { integrity: 95 }, critic: { overallScore: 80 } };

  it('cannot reach the publication bar on neutral defaults', () => {
    const none = rescoreTrustFromStats({}, html, sources);
    expect(none.score).toBeLessThanOrEqual(50);
    expect(none.vetoes.join()).toContain('not evaluated: claim grounding, fact check, citation check, critic');
    expect(rescoreTrustFromStats(all, html, sources).score).toBeGreaterThanOrEqual(65);
  });
  it.each(Object.keys(all))('is capped when only %s crashed', key => {
    expect(rescoreTrustFromStats({ ...all, [key]: { error: 'down' } }, html, sources).score).toBeLessThanOrEqual(50);
  });
});

describe('countDistinctCitedSources', () => {
  it('counts SRC, evidence and ref forms without double-counting', () => {
    const html = '<p>[SRC-3] claim <a href="#ref-3">3</a> <sup data-evidence="E7">7</sup></p>';
    expect(countDistinctCitedSources(html)).toBe(2);
  });
});
