#!/usr/bin/env node
/**
 * Member weight fit — inverse-Brier weights from a backtest run's
 * per-member probabilities (stored in results[].reasoning by the v2
 * adapter). Writes eval/backtest/member-weights.json; forecast.ts loads
 * it like platt.json. n is small — weights are shrunk toward uniform
 * (50% shrinkage) to limit overfitting.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const runPath = process.argv[2] ?? 'eval/backtest/runs/v2-30-v4.json';
const r = JSON.parse(readFileSync(runPath, 'utf8'));
const dropFit30 = process.argv.includes('--holdout');
const fit30 = dropFit30 ? new Set(JSON.parse(readFileSync('eval/backtest/questions-30.json', 'utf8')).questions.map(q => q.id)) : new Set();
const members = {};
for (const x of r.results.filter(q => q.p !== null && q.reasoning && !fit30.has(q.id))) {
  let j; try { j = JSON.parse(x.reasoning); } catch { continue; }
  if (!j.members) continue;
  for (const [m, p] of Object.entries(j.members)) {
    if (typeof p === 'number') (members[m] = members[m] ?? []).push({ p, y: x.y });
  }
}
// Base members (deepseek-2/glm-2 are repeat draws — fold both draws into the base name).
const folded = {};
for (const [m, arr] of Object.entries(members)) {
  const base = m.replace(/-2$/, '');
  (folded[base] = folded[base] ?? []).push(...arr);
}
const brierOf = {};
for (const [m, arr] of Object.entries(folded)) {
  brierOf[m] = arr.reduce((s, x) => s + (x.p - x.y) ** 2, 0) / arr.length;
}
// Inverse-brier weights, normalized, shrunk 50% toward uniform.
const inv = Object.fromEntries(Object.entries(brierOf).map(([m, b]) => [m, 1 / Math.max(0.05, b)]));
const sum = Object.values(inv).reduce((a, c) => a + c, 0);
const n = Object.keys(inv).length;
const weights = {};
for (const [m, w] of Object.entries(inv)) {
  weights[m] = +(0.5 * (w / sum) + 0.5 * (1 / n)).toFixed(4);
}
writeFileSync('eval/backtest/member-weights.json', JSON.stringify({ weights, brier: brierOf, fittedOn: runPath }, null, 2));
console.log('member briers:', JSON.stringify(brierOf));
console.log('weights:', JSON.stringify(weights));
