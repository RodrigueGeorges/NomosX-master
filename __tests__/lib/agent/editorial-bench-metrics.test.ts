import { cohenKappa, agreement, parseCsv, toCsv, parseLabel } from '@/lib/agent/editorial-bench-metrics';

describe('editorial bench metrics', () => {
  it('kappa is 1 on perfect agreement and ~0 at chance', () => {
    expect(cohenKappa([true, false, true, false], [true, false, true, false])).toBe(1);
    expect(cohenKappa([true, true, false, false], [true, false, true, false])).toBeCloseTo(0);
    expect(cohenKappa([], [])).toBeNull();
  });

  it('separates false holds from false passes', () => {
    const r = agreement('decision_ready', [true, true, false, false], [false, true, true, false]);
    expect(r).toMatchObject({ n: 4, accuracy: 0.5, falseHolds: 1, falsePasses: 1 });
  });

  it('round-trips the label sheet, quotes and commas included', () => {
    const csv = toCsv([{ id: 'a', notes: 'weak, "generic" advice' }], ['id', 'notes']);
    expect(parseCsv(csv)).toEqual([{ id: 'a', notes: 'weak, "generic" advice' }]);
  });

  it('reads French and English labels, blank as unlabelled', () => {
    expect(parseLabel('oui')).toBe(true);
    expect(parseLabel('0')).toBe(false);
    expect(parseLabel('')).toBeNull();
  });
});
