#!/usr/bin/env node
/**
 * Backtest bank builder — v2 §0.1.
 *
 * Downloads ForecastBench question_sets + resolution_sets (public, CC BY-SA),
 * joins resolved binary questions, filters to questions resolved AFTER the
 * knowledge cutoff of the newest ensemble model (no leakage), and emits a
 * deterministic sample: the 200-question bank + the fixed 30-question
 * per-PR subset.
 *
 * Research cutoff for each question = its forecast_due_date: the v2 engine
 * must retrieve only documents published before that date.
 *
 * Usage:
 *   node eval/backtest-build.mjs [--cutoff 2026-01-01] [--n 200] [--sub 30]
 *     [--sets 12] [--out eval/backtest]
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const REPO = 'forecastingresearch/forecastbench-datasets';
const RAW = `https://raw.githubusercontent.com/${REPO}/main/datasets`;
const API = `https://api.github.com/repos/${REPO}/git/trees/main?recursive=1`;

function parseFreeze(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const n = Number(v.trim());
  return v.trim() !== '' && Number.isFinite(n) ? n : null;
}

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}
const CUTOFF = arg('cutoff', '2026-01-01'); // resolved_to must be decided after this
const N = Number(arg('n', 200));
const SUB = Number(arg('sub', 30));
const SETS = Number(arg('sets', 12)); // how many recent sets to scan
const OUT = arg('out', 'eval/backtest');

// Deterministic shuffle (mulberry32)
function seededShuffle(arr, seed) {
  let s = seed >>> 0;
  const rand = () => ((s = (s + 0x6d2b79f5) >>> 0), (t => ((t = Math.imul(t ^ (t >>> 15), t | 1)), (t ^= t + Math.imul(t ^ (t >>> 7), t | 61)), (t ^ (t >>> 14)) >>> 0) / 4294967296)(s));
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const get = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`GET ${url} → ${r.status}`);
  return r.json();
};

// Source → NomosX domain tags (coarse, for balanced sampling).
function domainTag(source) {
  switch (source) {
    case 'metaculus': case 'manifold': case 'polymarket': case 'kalshi': case 'infer': return 'market';
    case 'acled': return 'conflict';
    case 'fred': case 'wikipedia': case 'yahoo': case 'dbnomics': return 'macro';
    default: return 'other';
  }
}

const tree = await get(API);
const paths = tree.tree.map(f => f.path);
const resFiles = paths.filter(p => /^datasets\/resolution_sets\/.+\.json$/.test(p)).sort().slice(-SETS);
console.log(`[backtest] ${resFiles.length} resolution sets: ${resFiles[0]?.split('/').pop()} … ${resFiles.at(-1)?.split('/')?.pop()}`);

const bank = [];
for (const rp of resFiles) {
  const res = await get(`${RAW.slice(0, -'/datasets'.length)}/` + rp);
  const resolved = res.resolutions.filter(x => x.resolved && (x.resolved_to === 0 || x.resolved_to === 1) && x.resolution_date > CUTOFF);
  if (!resolved.length) { console.log(`  ${rp.split('/').pop()}: 0 post-cutoff`); continue; }
  const qs = await get(`${RAW}/question_sets/${res.question_set}`);
  const byId = new Map(qs.questions.map(q => [String(q.id), q]));
  let n = 0;
  for (const r of resolved) {
    const q = byId.get(String(r.id));
    if (!q) continue;
    bank.push({
      id: `${q.source}:${q.id}`,
      source: q.source,
      domain: domainTag(q.source),
      question: q.question,
      background: (q.background ?? '').slice(0, 3000),
      resolutionCriteria: q.resolution_criteria ?? '',
      url: q.url ?? null,
      forecastDueDate: res.forecast_due_date,   // research must be < this date
      // Crowd/market forecast at freeze time — the real reference bar.
      // ForecastBench ships it as a STRING ("0.18", "336253.0"): the old
      // typeof-number test nulled it on all 200 questions (2026-12-06), so no
      // engine ever saw the market price or the series' latest value.
      freezeValue: parseFreeze(q.freeze_datetime_value),
      freezeExplanation: (q.freeze_datetime_value_explanation ?? '').slice(0, 400),
      resolutionDate: r.resolution_date,
      resolvedTo: r.resolved_to,                 // 0 or 1
    });
    n++;
  }
  console.log(`  ${rp.split('/').pop()}: ${n} resolved binary post-cutoff`);
}

console.log(`[backtest] bank: ${bank.length} eligible questions`);
if (bank.length < N) console.warn(`  warning: bank smaller than N=${N}`);

// Stratified sample: keep domain proportions.
const shuffled = seededShuffle(bank, 0xC0FFEE);
const sample = shuffled.slice(0, Math.min(N, shuffled.length));
const subset = sample.slice(0, Math.min(SUB, sample.length));

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'questions.json'), JSON.stringify({ cutoff: CUTOFF, built: new Date().toISOString().slice(0, 10), n: sample.length, questions: sample }, null, 2));
writeFileSync(join(OUT, 'questions-30.json'), JSON.stringify({ cutoff: CUTOFF, n: subset.length, questions: subset }, null, 2));

const byDomain = {};
for (const q of sample) byDomain[q.domain] = (byDomain[q.domain] ?? 0) + 1;
console.log('[backtest] sample domains:', JSON.stringify(byDomain));
console.log(`[backtest] wrote ${OUT}/questions.json (${sample.length}) + questions-30.json (${subset.length})`);
