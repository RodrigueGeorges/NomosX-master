#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const cells = process.argv.slice(2).filter(x => !x.startsWith('--'));
const useTable = process.argv.includes('--table');
const wanted = cells.length ? cells : ['b0s0', 'b0s1', 'b1s1'];
const path = c => `eval/backtest/runs/v2-30-v9-${c}.json`;
const br = r => (r.p - r.y) ** 2;
const mean = xs => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);

function load(cell) {
  const rows = new Map();
  const report = JSON.parse(readFileSync(path(cell), 'utf8'));
  for (const r of report.results ?? []) {
    if (r.p === null || r.p === undefined) continue;
    let z = {};
    try { z = JSON.parse(r.reasoning ?? '{}'); } catch { z = {}; }
    rows.set(r.id, { ...r, z, brier: br(r) });
  }
  return [...rows.values()];
}

function bootstrap(xs, iters = 10000) {
  let seed = 88172645463325252n;
  const rnd = () => {
    seed ^= seed << 13n & 0xffffffffffffffffn; seed ^= seed >> 7n; seed ^= seed << 17n & 0xffffffffffffffffn;
    return Number(seed % 1000000n) / 1000000;
  };
  const ms = [];
  for (let k = 0; k < iters; k++) {
    let s = 0;
    for (let i = 0; i < xs.length; i++) s += xs[Math.floor(rnd() * xs.length)];
    ms.push(s / xs.length);
  }
  ms.sort((a, b) => a - b);
  return [ms[Math.floor(0.025 * iters)], ms[Math.floor(0.975 * iters)]];
}

const data = Object.fromEntries(wanted.map(c => [c, load(c)]));
console.log('## cell summaries');
for (const c of wanted) {
  const rs = data[c];
  const sim = rs.map(r => r.z.toolCounts?.similar_questions ?? 0);
  console.log(`${c}: scored=${rs.length} brier=${mean(rs.map(br)).toFixed(4)} cost=$${rs.reduce((s, r) => s + (r.costUsd ?? 0), 0).toFixed(2)} meanP=${mean(rs.map(r => r.p)).toFixed(3)} simQ/row=${mean(sim).toFixed(1)} zeroSim=${sim.filter(x => x === 0).length}/${sim.length}`);
}

function compare(a, b) {
  const A = new Map(data[a].map(r => [r.id, r]));
  const B = new Map(data[b].map(r => [r.id, r]));
  const ids = [...A.keys()].filter(id => B.has(id));
  const ds = ids.map(id => A.get(id).brier - B.get(id).brier);
  if (!ds.length) return console.log(`${a}-${b}: no overlap`);
  const [lo, hi] = bootstrap(ds);
  console.log(`${a}-${b}: n=${ids.length} mean=${mean(ds).toFixed(4)} boot95=[${lo.toFixed(4)},${hi.toFixed(4)}] better=${ds.filter(x => x < 0).length} worse=${ds.filter(x => x > 0).length} median=${ds.sort((x, y) => x - y)[Math.floor(ds.length / 2)].toFixed(4)}`);
}
console.log('\n## paired brier deltas (negative means first cell is better)');
if (data.b0s1 && data.b0s0) compare('b0s1', 'b0s0');
if (data.b1s1 && data.b0s1) compare('b1s1', 'b0s1');
if (data.b1s1 && data.b0s0) compare('b1s1', 'b0s0');

console.log('\n## member/base-rate diagnostics');
for (const c of wanted) {
  const exact = {}, dev = [];
  for (const r of data[c]) {
    for (const [m, x] of Object.entries(r.z.baseRates ?? {})) {
      exact[m] ??= [0, 0]; exact[m][1]++; if (Math.abs(x - 0.5) < 1e-9) exact[m][0]++;
    }
    if (r.z.belief !== null && r.z.belief !== undefined) {
      for (const x of Object.values(r.z.members ?? {})) dev.push(Math.abs(x - r.z.belief));
    }
  }
  const ex = Object.entries(exact).map(([m, [k, n]]) => `${m}:${k}/${n}`).join(' ');
  console.log(`${c}: exact-0.5 baseRates ${ex}${dev.length ? ` beliefMAdev=${mean(dev).toFixed(3)}` : ''}`);
}

if (useTable && data.b0s0 && data.b0s1 && data.b1s1) {
  console.log('\n## common-question table: id y p_b0s0 p_b0s1 p_b1s1 simDelta beliefDelta');
  const A = new Map(data.b0s0.map(r => [r.id, r])), B = new Map(data.b0s1.map(r => [r.id, r])), C = new Map(data.b1s1.map(r => [r.id, r]));
  const ids = [...A.keys()].filter(id => B.has(id) && C.has(id));
  const rows = ids.map(id => {
    const a = A.get(id), b = B.get(id), c = C.get(id);
    return { id, y: a.y, a: a.p, b: b.p, c: c.p, sd: b.brier - a.brier, bd: c.brier - b.brier };
  }).sort((x, y) => x.sd - y.sd);
  for (const r of rows) console.log(`${r.id} ${r.y} ${r.a.toFixed(2)} ${r.b.toFixed(2)} ${r.c.toFixed(2)} ${r.sd >= 0 ? '+' : ''}${r.sd.toFixed(3)} ${r.bd >= 0 ? '+' : ''}${r.bd.toFixed(3)}`);
}
