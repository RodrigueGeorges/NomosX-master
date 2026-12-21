import { runAtomicFactGate } from '../../../lib/agent/atomic-fact-gate';

describe('runAtomicFactGate — one citation = one atomic fact', () => {
  it('flags an uncited sentence carrying a statistic', () => {
    const r = runAtomicFactGate('<p>The agreement was signed in 2020 and trade rose by 42% across the region.</p>');
    expect(r.passed).toBe(false);
    expect(r.violations.length).toBeGreaterThan(0);
  });
  it('passes cited empirical sentences', () => {
    const r = runAtomicFactGate('<p>The agreement was signed in 2020 [SRC-4] and trade rose by 42% [SRC-5].</p>');
    expect(r.passed).toBe(true);
  });
  it('flags uncited attribution (according to / selon / montre que)', () => {
    expect(runAtomicFactGate('<p>According to the IMF the deficit widened sharply last year.</p>').passed).toBe(false);
    expect(runAtomicFactGate('<p>Selon le FMI le déficit se creuse.</p>').passed).toBe(false);
  });
  it('exempts NomosX-analysis framings', () => {
    const r = runAtomicFactGate('<p>The evidence indicates that leverage shifted in 2020 toward bilateral bargaining.</p>');
    expect(r.passed).toBe(true);
  });
  it('passes pure analysis without empirical markers', () => {
    expect(runAtomicFactGate('<p>This dynamic reshapes the regional architecture in ways the literature underestimates.</p>').passed).toBe(true);
  });
  it('flags uncited dated events', () => {
    expect(runAtomicFactGate('<p>The invasion launched in February 2022 reshaped energy markets.</p>').passed).toBe(false);
  });
  it('normalizes sup-cite tags before scanning', () => {
    expect(runAtomicFactGate('<p>Trade rose by 42%<sup class="cite"><a href="#ref-3">[3]</a></sup> across the region.</p>').passed).toBe(true);
  });
  it('exempts scenario/methodology sections', () => {
    const html = '<section class="scenarios-block"><p>Probability 65% by 2027 with CI bounds.</p></section><p>Clean prose here.</p>';
    expect(runAtomicFactGate(html).passed).toBe(true);
  });
});
