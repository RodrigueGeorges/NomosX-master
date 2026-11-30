#!/usr/bin/env node
/**
 * Platt calibrator — fits a,b on logit(p) → resolved outcome over a run file,
 * writes eval/backtest/platt.json. The v2 adapter loads it via setPlattParams.
 * Usage: node eval/platt-fit.mjs eval/backtest/runs/v2-30.json
 */
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2];
const run = JSON.parse(readFileSync(file, 'utf8'));
const pts = run.results.filter(r => r.p !== null).map(r => ({ x: Math.log(r.p / (1 - r.p)), y: r.y }));
if (pts.length < 15) { console.error(`need ≥15 points, have ${pts.length}`); process.exit(1); }

// Logistic regression, plain gradient descent.
let a = 1, b = 0;
const sig = z => 1 / (1 + Math.exp(-z));
for (let it = 0; it < 20000; it++) {
  let ga = 0, gb = 0;
  for (const { x, y } of pts) { const e = sig(a * x + b) - y; ga += e * x; gb += e; }
  a -= 0.01 * ga / pts.length; b -= 0.01 * gb / pts.length;
}
const brier = pts.reduce((s, { x, y }) => s + (sig(a * x + b) - y) ** 2, 0) / pts.length;
console.log(`fit on ${pts.length} pts: a=${a.toFixed(3)} b=${b.toFixed(3)} → calibrated brier=${brier.toFixed(4)} (raw ${run.brier})`);
writeFileSync('eval/backtest/platt.json', JSON.stringify({ a: +a.toFixed(4), b: +b.toFixed(4), fittedOn: file, n: pts.length }, null, 2));
console.log('wrote eval/backtest/platt.json');
