/**
 * Jury health-check analysis — jury-v1 is a HEALTH CHECK, not a ranking.
 * Excludes ranked_sources and format_style (no bibliography in the set —
 * structurally unfair to every juror). Reports per juror: confusion matrix,
 * false-YES rate (YES on defective notes — the dangerous error), parse rate,
 * uniform-vote flag. Pass criteria (user directive): parsed responses exist
 * and the juror does not vote uniformly.
 */
import { readFileSync, existsSync } from 'fs';

const EXCLUDED = new Set(['ranked_sources', 'format_style']);
const jurors = ['glm', 'nemotron', 'qwen', 'minimax'];

console.log('=== JURY HEALTH CHECK — jury-v1 (control, not ranking) ===');
console.log('excluded: ranked_sources, format_style (no bibliography in set)\n');

let allPass = true;
for (const jk of jurors) {
  const file = 'data/calibration/raw-' + jk + '.jsonl';
  if (!existsSync(file)) { console.log(jk + ': NO DATA'); allPass = false; continue; }
  const rows = readFileSync(file, 'utf-8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => !EXCLUDED.has(r.criterion));

  let tp = 0, tn = 0, fp = 0, fn = 0, err = 0;
  for (const r of rows) {
    // salvage: verdicts lost to the strict \b parser — error text starting
    // 'unparseable: YES' or 'unparseable: NO' carries the verdict (parser fixed
    // in production; this lets us score the pre-fix raw rows faithfully).
    if (r.verdict === null && typeof r.error === 'string') {
      const salvage = r.error.match(/^unparseable: (YES|NO)(?![a-z])/i);
      if (salvage) r.verdict = salvage[1].toUpperCase() === 'YES';
    }
    if (r.verdict === null) { err++; continue; }
    if (r.truth === true && r.verdict === true) tp++;
    else if (r.truth === false && r.verdict === false) tn++;
    else if (r.truth === false && r.verdict === true) fp++;
    else fn++;
  }
  const judged = tp + tn + fp + fn;
  const defective = fp + tn;
  const falseYesRate = defective > 0 ? (100 * fp / defective) : 0;
  const yesCount = tp + fp, noCount = tn + fn;
  const uniform = judged > 0 && (yesCount === judged || noCount === judged);
  const parseRate = rows.length > 0 ? (100 * judged / rows.length) : 0;
  const pass = judged > 0 && !uniform;

  console.log(jk.toUpperCase() + (pass ? ' — PASS' : ' — FAIL') + (uniform ? ' (uniform vote)' : ''));
  console.log('  confusion: tp=' + tp + ' tn=' + tn + ' fp=' + fp + ' fn=' + fn + ' err=' + err + '/' + rows.length);
  console.log('  FALSE-YES rate: ' + falseYesRate.toFixed(1) + '% (' + fp + '/' + defective + ' defective judged YES)');
  console.log('  parse rate: ' + parseRate.toFixed(0) + '%, yes/no split: ' + yesCount + '/' + noCount);
  console.log('  per-criterion errors:');
  const byCrit = {};
  for (const r of rows) {
    byCrit[r.criterion] = byCrit[r.criterion] || { fp: 0, fn: 0, err: 0, ok: 0 };
    if (r.verdict === null) byCrit[r.criterion].err++;
    else if (r.truth === false && r.verdict === true) byCrit[r.criterion].fp++;
    else if (r.truth === true && r.verdict === false) byCrit[r.criterion].fn++;
    else byCrit[r.criterion].ok++;
  }
  for (const [cid, s] of Object.entries(byCrit)) {
    console.log('    ' + cid.padEnd(24) + 'fp=' + s.fp + ' fn=' + s.fn + ' err=' + s.err + ' ok=' + s.ok);
  }
  console.log('');
  if (!pass) allPass = false;
}
console.log(allPass ? '>>> ALL JURORS PASS — v12 may launch' : '>>> HEALTH CHECK FAILED — do not launch v12');
