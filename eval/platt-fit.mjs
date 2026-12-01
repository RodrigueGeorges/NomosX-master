#!/usr/bin/env node
/**
 * Platt calibrator — fits both a global (a,b) and a hierarchical model
 * (shared slope, per-domain intercepts), writes whichever beats raw brier
 * in-sample by the larger margin. At n=30 the hierarchical fit overfits;
 * it only wins once the bank run is large enough to support it.
 * Usage: node eval/platt-fit.mjs eval/backtest/runs/v2-30.json
 */
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2];
const run = JSON.parse(readFileSync(file, 'utf8'));
const bank = JSON.parse(readFileSync('eval/backtest/questions.json', 'utf8'));
const domainOf = Object.fromEntries(bank.questions.map(q => [q.id, q.domain ?? 'other']));

const dropFit30 = process.argv.includes('--holdout');
const fit30 = dropFit30 ? new Set(JSON.parse(readFileSync('eval/backtest/questions-30.json', 'utf8')).questions.map(q => q.id)) : new Set();
const pts = run.results.filter(r => r.p !== null && !fit30.has(r.id)).map(r => {
  let p = r.p;
  try {
    const j = JSON.parse(r.reasoning ?? 'null');
    if (Number.isFinite(j?.rawMean)) p = Math.min(0.99, Math.max(0.01, j.rawMean));
  } catch { /* older runs only have the final probability */ }
  return { x: Math.log(p / (1 - p)), y: r.y, f: domainOf[r.id] ?? 'other' };
});
if (pts.length < 15) { console.error(`need ≥15 points, have ${pts.length}`); process.exit(1); }
const sig = z => 1 / (1 + Math.exp(-z));
const brierOf = fn => pts.reduce((s, p) => s + (fn(p) - p.y) ** 2, 0) / pts.length;
const raw = brierOf(p => sig(p.x));

// ── global fit ──
function fitGlobal() {
  let a = 1, b = 0;
  for (let it = 0; it < 20000; it++) {
    let ga = 0, gb = 0;
    for (const { x, y } of pts) { const e = sig(a * x + b) - y; ga += e * x; gb += e; }
    a -= 0.01 * ga / pts.length; b -= 0.01 * gb / pts.length;
  }
  return { a, b };
}

// ── hierarchical fit: shared slope, per-domain intercept, gentle shrinkage ──
function fitHier() {
  const counts = {};
  for (const p of pts) counts[p.f] = (counts[p.f] ?? 0) + 1;
  const big = Object.keys(counts).filter(f => counts[f] >= 8);
  if (!big.length) return null;
  let a = 1;
  const bs = Object.fromEntries([...big, '__global__'].map(f => [f, 0]));
  const bOf = f => (big.includes(f) ? bs[f] : bs.__global__);
  for (let it = 0; it < 20000; it++) {
    let ga = 0;
    const gb = Object.fromEntries(Object.keys(bs).map(f => [f, 0]));
    for (const { x, y, f } of pts) {
      const e = sig(a * x + bOf(f)) - y;
      ga += e * x;
      gb[big.includes(f) ? f : '__global__'] += e;
    }
    a -= 0.01 * ga / pts.length;
    for (const f of Object.keys(bs)) bs[f] -= 0.01 * gb[f] / pts.length;
    // One gentle shrinkage pass at the end, not inside the loop.
  }
  for (const f of big) bs[f] = 0.7 * bs[f] + 0.3 * bs.__global__;
  return { a, bs, big, bOf };
}

const g = fitGlobal();
const gBrier = brierOf(p => sig(g.a * p.x + g.b));
console.log(`global: a=${g.a.toFixed(3)} b=${g.b.toFixed(3)} → brier=${gBrier.toFixed(4)} (raw ${raw.toFixed(4)})`);

const h = fitHier();
let hBrier = Infinity, famOut = null;
if (h) {
  hBrier = brierOf(p => sig(h.a * p.x + h.bOf(p.f)));
  famOut = Object.fromEntries(h.big.map(f => [f, +h.bs[f].toFixed(4)]));
  console.log(`hier:   a=${h.a.toFixed(3)} families=${JSON.stringify(famOut)} → brier=${hBrier.toFixed(4)}`);
}

// Pick the winner — but never ship a fit that's worse than raw in-sample.
if (h && hBrier < gBrier && hBrier < raw) {
  writeFileSync('eval/backtest/platt.json', JSON.stringify({ a: +h.a.toFixed(4), b: +h.bs.__global__.toFixed(4), families: famOut, fittedOn: file, n: pts.length }, null, 2));
  console.log('wrote HIERARCHICAL platt.json');
} else if (gBrier < raw) {
  writeFileSync('eval/backtest/platt.json', JSON.stringify({ a: +g.a.toFixed(4), b: +g.b.toFixed(4), fittedOn: file, n: pts.length }, null, 2));
  console.log('wrote GLOBAL platt.json');
} else {
  writeFileSync('eval/backtest/platt.json', JSON.stringify({ a: 1, b: 0, fittedOn: file, n: pts.length, note: 'no fit beat raw — identity' }, null, 2));
  console.log('no fit beat raw — wrote IDENTITY platt.json');
}
