#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const runPath = process.argv[2] ?? 'eval/backtest/runs/v2-200-v9-b0s1.json';
const run = JSON.parse(readFileSync(runPath, 'utf8'));
const bank = JSON.parse(readFileSync('eval/backtest/questions.json', 'utf8'));
const fitIds = new Set(JSON.parse(readFileSync('eval/backtest/questions-30.json', 'utf8')).questions.map(q => q.id));
const domainOf = Object.fromEntries(bank.questions.map(q => [q.id, q.domain ?? 'other']));
const mean = xs => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
const br = (p, y) => (p - y) ** 2;
const sig = z => 1 / (1 + Math.exp(-z));

function rawOf(r) {
  try {
    const z = JSON.parse(r.reasoning ?? '{}');
    return Number.isFinite(z.rawMean) ? z.rawMean : r.p;
  } catch { return r.p; }
}
function zOf(r) {
  try { return JSON.parse(r.reasoning ?? '{}'); } catch { return {}; }
}
const rows = [];
for (const r of run.results ?? []) {
  if (r.p === null || r.p === undefined || rows.some(x => x.id === r.id)) continue;
  rows.push({ ...r, raw: rawOf(r), z: zOf(r), domain: domainOf[r.id] ?? 'other', fit: fitIds.has(r.id) });
}
function summarize(rs, label) {
  if (!rs.length) return;
  const cal = mean(rs.map(r => br(r.p, r.y)));
  const raw = mean(rs.map(r => br(r.raw, r.y)));
  const base = mean(rs.map(r => br(1 / 3, r.y)));
  const meanP = mean(rs.map(r => r.p));
  const yes = mean(rs.map(r => r.y));
  console.log(`${label}: n=${rs.length} calibrated=${cal.toFixed(4)} raw=${raw.toFixed(4)} const1/3=${base.toFixed(4)} meanP=${meanP.toFixed(3)} yesRate=${yes.toFixed(3)} cost=$${rs.reduce((s, r) => s + (r.costUsd ?? 0), 0).toFixed(2)}`);
}
function bootDelta(rs, iters = 10000) {
  const ds = rs.map(r => br(r.p, r.y) - br(r.raw, r.y));
  let seed = 88172645463325252n;
  const rnd = () => {
    seed ^= seed << 13n & 0xffffffffffffffffn; seed ^= seed >> 7n; seed ^= seed << 17n & 0xffffffffffffffffn;
    return Number(seed % 1000000n) / 1000000;
  };
  const ms = [];
  for (let k = 0; k < iters; k++) {
    let s = 0;
    for (let i = 0; i < ds.length; i++) s += ds[Math.floor(rnd() * ds.length)];
    ms.push(s / ds.length);
  }
  ms.sort((a, b) => a - b);
  return [mean(ds), ms[Math.floor(0.025 * iters)], ms[Math.floor(0.975 * iters)]];
}

console.log(`run=${runPath} rows=${rows.length} failed=${(run.results ?? []).filter(r => r.p === null).length}`);
summarize(rows, 'all');
summarize(rows.filter(r => r.fit), 'fit30');
const holdout = rows.filter(r => !r.fit);
summarize(holdout, 'holdout');
if (holdout.length) {
  const [d, lo, hi] = bootDelta(holdout);
  console.log(`holdout calibration effect cal-raw: mean=${d.toFixed(4)} boot95=[${lo.toFixed(4)},${hi.toFixed(4)}] (negative = calibration helps)`);
}

console.log('\ncohorts (holdout, calibrated/raw):');
const groups = new Map();
for (const r of holdout) {
  const key = `${r.id.split(':')[0]}/${r.domain}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(r);
}
for (const [g, rs] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length)) {
  if (rs.length < 3) continue;
  console.log(`${g}: n=${rs.length} cal=${mean(rs.map(r => br(r.p, r.y))).toFixed(3)} raw=${mean(rs.map(r => br(r.raw, r.y))).toFixed(3)} yes=${mean(rs.map(r => r.y)).toFixed(2)} meanP=${mean(rs.map(r => r.p)).toFixed(2)}`);
}

console.log('\ncalibration bins (holdout):');
for (let k = 0; k < 10; k++) {
  const rs = holdout.filter(r => r.p >= k / 10 && r.p < (k + 1) / 10);
  if (rs.length) console.log(`[${(k / 10).toFixed(1)},${((k + 1) / 10).toFixed(1)}): n=${rs.length} meanP=${mean(rs.map(r => r.p)).toFixed(2)} freqY=${mean(rs.map(r => r.y)).toFixed(2)}`);
}

console.log('\nmember diagnostics (holdout):');
const members = {};
for (const r of holdout) {
  for (const [m, p] of Object.entries(r.z.members ?? {})) {
    if (typeof p === 'number') (members[m] = members[m] ?? []).push({ p, y: r.y });
  }
}
for (const [m, xs] of Object.entries(members)) console.log(`${m}: n=${xs.length} brier=${mean(xs.map(x => br(x.p, x.y))).toFixed(4)} meanP=${mean(xs.map(x => x.p)).toFixed(3)}`);
const sim = holdout.map(r => r.z.toolCounts?.similar_questions ?? 0);
if (sim.length) console.log(`similar_questions: mean=${mean(sim).toFixed(1)} zero=${sim.filter(x => x === 0).length}/${sim.length}`);
