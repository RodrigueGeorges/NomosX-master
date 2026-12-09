import { calibrateThreshold, conformalQuantileRank, activeRerankThreshold, CONFORMAL_ALPHA } from '@/lib/agent/conformal';

describe('split-conformal reranker threshold', () => {
  it('quantile rank follows ceil((n+1)(1-alpha)) capped at n', () => {
    expect(conformalQuantileRank(100, 0.1)).toBe(91); // ceil(101*0.9)=91
    expect(conformalQuantileRank(10, 0.1)).toBe(10);  // ceil(11*0.9)=10 (capped)
    expect(conformalQuantileRank(1, 0.1)).toBe(1);
  });

  it('threshold keeps at least (1-alpha) of relevant calibration scores', () => {
    // 100 calibration-positive scores, uniform in [0,1)
    const scores = Array.from({ length: 100 }, (_, i) => i / 100);
    const t = calibrateThreshold(scores, 0.1)!;
    const kept = scores.filter((s) => s >= t).length;
    expect(kept / scores.length).toBeGreaterThanOrEqual(0.9);
  });

  it('is stricter with more confident calibration data, looser when noisy', () => {
    const confident = Array.from({ length: 50 }, () => 0.95);
    const noisy = Array.from({ length: 50 }, (_, i) => 0.3 + (i % 20) * 0.03);
    expect(calibrateThreshold(confident)!).toBeGreaterThan(calibrateThreshold(noisy)!);
  });

  it('never emits a fixed 55%-of-best-style threshold — bounds in [0,1]', () => {
    const t = calibrateThreshold([0.99, 0.98, 0.97])!;
    expect(t).toBeGreaterThanOrEqual(0);
    expect(t).toBeLessThanOrEqual(1);
  });

  it('cold start is a recall-prior flagged as such, never silent', () => {
    const a = activeRerankThreshold();
    expect(a.source).toBe('cold-start-recall-prior');
    expect(a.threshold).toBeLessThanOrEqual(0.1);
    expect(a.alpha).toBe(CONFORMAL_ALPHA);
  });

  it('uses conformal once calibration data exists', () => {
    const a = activeRerankThreshold([0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0.05]);
    expect(a.source).toBe('conformal');
  });

  it('empty calibration returns null threshold, not a crash', () => {
    expect(calibrateThreshold([])).toBeNull();
  });
});
