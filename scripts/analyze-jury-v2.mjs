/**
 * jury-v2 analysis — false-YES rate per juror per criterion, with Wilson
 * confidence intervals. This is the reference measurement for lifting the
 * publication HOLD: false-YES rate must be <= 5% (user directive 2026-12-15).
 *
 * Unlike jury-v1 (health check), v2 includes ranked_sources and format_style
 * (synthetic positives carry a bibliography) and real-negative labels are
 * selective (unlabeled criteria are simply absent from the raw rows).
 */
import { readFileSync, existsSync } from 'fs';

const jurors = ['glm', 'nemotron', 'qwen', 'minimax'];

/** Wilson score interval (95%) — the right CI for small binomial samples. */
function wilson(k, n) {
  if (n === 0) return null;
  const z = 1.96, p = k / n;
  const denom = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / denom;
  const margin = (z / denom) * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return { lo: Math.max(0, center - margin), hi: Math.min(1, center + margin), p };
}

console.log('=== JURY-v2 — reference measurement for HOLD lifting ===');
console.log('threshold: false-YES rate <= 5% (upper Wilson bound, per juror overall)\n');

const summary = {};
for (const jk of jurors) {
  const file = 'data/calibration/raw-v2-' + jk + '.jsonl';
  if (!existsSync(file)) { console.log(jk + ': NO DATA (run: node scripts/calibrate-jury.mjs --juror ' + jk + ' --set v2)'); continue; }
  const rows = readFileSync(file, 'utf-8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));

  // salvage pre-fix parser losses (same rule as production)
  for (const r of rows) {
    if (r.verdict === null && typeof r.error === 'string') {
      const s = r.error.match(/^unparseable: (YES|NO)(?![a-z])/i);
      if (s) r.verdict = s[1].toUpperCase() === 'YES';
    }
  }

  const perCrit = {};
  let allFp = 0, allDefective = 0, errCount = 0;
  for (const r of rows) {
    if (r.verdict === null) { errCount++; continue; }
    perCrit[r.criterion] = perCrit[r.criterion] || { fp: 0, defective: 0, fn: 0, positive: 0 };
    if (r.truth === false) {
      perCrit[r.criterion].defective++;
      allDefective++;
      if (r.verdict === true) { perCrit[r.criterion].fp++; allFp++; }
    } else {
      perCrit[r.criterion].positive++;
      if (r.verdict === false) perCrit[r.criterion].fn++;
    }
  }

  console.log(jk.toUpperCase());
  console.log('  per-criterion false-YES (YES on defective note):');
  for (const [cid, s] of Object.entries(perCrit)) {
    const w = wilson(s.fp, s.defective);
    const str = w ? (100 * w.p).toFixed(0) + '% [' + (100 * w.lo).toFixed(0) + '-' + (100 * w.hi).toFixed(0) + '] (n=' + s.defective + ')' : 'no defective cases';
    console.log('    ' + cid.padEnd(24) + str);
  }
  const overall = wilson(allFp, allDefective);
  if (overall) {
    const pass = overall.hi <= 0.05;
    console.log('  OVERALL false-YES: ' + (100 * overall.p).toFixed(1) + '% [' + (100 * overall.lo).toFixed(1) + '-' + (100 * overall.hi).toFixed(1) + '] n=' + allDefective + ' — upper bound ' + (pass ? '<= 5% PASS' : '> 5% FAIL'));
    summary[jk] = { fp: allFp, defective: allDefective, upper: overall.hi, pass };
  }
  console.log('  errors: ' + errCount + '/' + rows.length + '\n');
}

const passes = Object.values(summary);
if (passes.length === jurors.length) {
  console.log(passes.every(s => s.pass) ? '>>> ALL JURORS <= 5% upper bound — jury-v2 leg of HOLD lifting satisfied' : '>>> false-YES above 5% on at least one juror — HOLD stays');
}
