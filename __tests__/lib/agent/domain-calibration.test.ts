import { fitDomainCalibration, paramsFor, calibrateProbability, SHRINK_K } from '@/lib/agent/domain-calibration';

// Overconfident forecaster: says 0.9 / 0.1 but is right only 70 % of the time.
function overconfident(n: number, domain: string) {
  return Array.from({ length: n }, (_, i) => {
    const high = i % 2 === 0;
    const right = i % 10 < 7;
    return { p: high ? 0.9 : 0.1, y: ((high === right) ? 1 : 0) as 0 | 1, domain };
  });
}

describe('domain calibration (hierarchical Platt)', () => {
  it('stays identity below 30 resolved forecasts — never a borrowed curve', () => {
    const cal = fitDomainCalibration(overconfident(20, 'geo'));
    expect(cal.global.n).toBe(0);
    expect(calibrateProbability(0.9, cal, 'geo')).toBeCloseTo(0.9, 3);
  });

  it('softens an overconfident track record toward its hit rate', () => {
    const cal = fitDomainCalibration(overconfident(200, 'geo'));
    expect(cal.global.a).toBeLessThan(1);
    const p = calibrateProbability(0.9, cal, 'geo');
    expect(p).toBeLessThan(0.85);
    expect(p).toBeGreaterThan(0.6);
  });

  it('shrinks a domain fit toward the global one and falls back to global for unseen domains', () => {
    const rows = [...overconfident(160, 'geo'), ...overconfident(40, 'energy').map(r => ({ ...r, y: (r.p > 0.5 ? 1 : 0) as 0 | 1 }))];
    const cal = fitDomainCalibration(rows);
    const energy = cal.byDomain.energy;
    expect(energy.n).toBe(40);
    const lam = 40 / (40 + SHRINK_K);
    expect(energy.a).toBeLessThan(cal.global.a + (10 - cal.global.a) * lam + 1e-6);
    expect(paramsFor(cal, 'unknown')).toEqual(cal.global);
  });
});
