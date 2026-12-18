/**
 * Structural integrity gate control — user directive 2026-12-18.
 * Validates detectors against the jury-v2 calibration corpus:
 * synthetic positives must pass, mechanically degraded variants must fail
 * on exactly the degraded criterion, and the gate wires the check as hard.
 */
import { checkStructuralIntegrity, STRUCTURAL_DETECTORS } from '../../../lib/agent/structural-integrity';
import { readFileSync, existsSync } from 'fs';
import * as path from 'path';

const CALIB = path.join(process.cwd(), 'data', 'calibration');

function loadCases(): Array<{ id: string; note: string; labels: Record<string, boolean>; origin?: string }> {
  const file = path.join(CALIB, 'jury-v2.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf-8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
}

const STRUCTURAL = ['scenario_probability', 'counter_evidence', 'required_elements', 'ranked_sources'] as const;

describe('structural integrity — deterministic detectors', () => {
  const cases = loadCases();
  const synthetics = cases.filter(c => c.origin === 'synthetic' || c.origin === 'synthetic-degraded');

  test('calibration corpus is present and non-empty', () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  test('every clean synthetic positive passes all four detectors', () => {
    const cleans = synthetics.filter(c => c.origin === 'synthetic');
    expect(cleans.length).toBeGreaterThan(0);
    for (const c of cleans) {
      const r = checkStructuralIntegrity(c.note);
      expect({ id: c.id, failures: r.failures }).toEqual({ id: c.id, failures: [] });
    }
  });

  test('a degraded variant fails the detector for its degraded structural criterion', () => {
    const degraded = synthetics.filter(c => c.origin === 'synthetic-degraded');
    expect(degraded.length).toBeGreaterThan(0);
    let checked = 0;
    for (const c of degraded) {
      const target = STRUCTURAL.find(s => c.labels[s] === false);
      if (!target) continue; // degradation targeted a non-structural criterion
      const r = STRUCTURAL_DETECTORS[target](c.note);
      expect({ id: c.id, target, ok: r.ok }).toEqual({ id: c.id, target, ok: false });
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  test('a clean note with all structural elements passes end-to-end', () => {
    const good = `<h1>Note</h1><p>Bottom line: thesis.</p>
<h2>Base rate</h2><p>The reference class shows 3 of 4 episodes.</p>
<h2>Actor map</h2><p>Iran wants leverage.</p>
<h2>Scenarios</h2><p>Scenario A (55%, interval 45-65%) happens.</p>
<h2>Counter-evidence</h2><p>Against the thesis: attrition.</p>
<h2>Sources</h2><p>[SRC-1] a [SRC-2] b [SRC-3] c</p>`;
    const r = checkStructuralIntegrity(good);
    expect(r.passed).toBe(true);
    expect(r.failures).toEqual([]);
  });

  test('a citation-bare note fails ranked_sources even with sections present', () => {
    const bare = `<h1>Note</h1><h2>Actor map</h2><p>x</p><h2>Scenarios</h2><p>55% likely.</p><h2>Counter-evidence</h2><p>y</p>`;
    const r = checkStructuralIntegrity(bare);
    expect(r.passed).toBe(false);
    expect(r.failures).toContain('ranked_sources');
  });

  test('scenario section without percentages fails scenario_probability', () => {
    const vague = `<h1>n</h1><h2>Actor map</h2><p>a</p><h2>Scenarios</h2><p>Things could escalate or not, depending.</p><h2>Controversies</h2><p>c</p><p>[1] [2] [3]</p>`;
    const r = checkStructuralIntegrity(vague);
    expect(r.failures).toContain('scenario_probability');
  });

  test('legacy vocabulary counts: Controversies/Stakeholders sections satisfy their criteria', () => {
    const legacy = `<h1>n</h1><h2>Stakeholders</h2><p>a</p><h2>Scenarios</h2><p>55% likely.</p><h2>Controversies</h2><p>c</p><p>Historical frequency: 3 of the last 4 episodes.</p><p><a href="x">1</a><a href="y">2</a><a href="z">3</a></p>`;
    const r = checkStructuralIntegrity(legacy);
    expect(r.failures).not.toContain('counter_evidence');
    expect(r.failures).not.toContain('required_elements');
    expect(r.failures).not.toContain('ranked_sources');
  });

  test('required_elements needs BOTH actor mapping and base rate — one alone is a defect', () => {
    const actorsOnly = `<h1>n</h1><h2>Actor map</h2><p>a</p><h2>Scenarios</h2><p>55%.</p><h2>Counter-evidence</h2><p>c</p><p>[1] [2] [3]</p>`;
    expect(checkStructuralIntegrity(actorsOnly).failures).toContain('required_elements');
    const baseRateOnly = actorsOnly.replace('<h2>Actor map</h2>', '<h2>Context</h2>').replace('[1] [2] [3]', 'base rate: 3 of 4 episodes. [1] [2] [3]');
    expect(checkStructuralIntegrity(baseRateOnly).failures).toContain('required_elements');
  });
});

describe('structural integrity — gate wiring', () => {
  test('structural_integrity is registered as a hard gate failure', () => {
    const gateSrc = readFileSync(path.join(process.cwd(), 'lib', 'agent', 'publication-gate.ts'), 'utf-8');
    expect(gateSrc).toContain('structural_integrity');
    // it sits in the hard-failure list — a structural defect holds the note
    const hardList = gateSrc.match(/const hardFailures[\s\S]*?\.includes\(check\.checkType\)/);
    expect(hardList?.[0]).toContain('"structural_integrity"');
  });
});
