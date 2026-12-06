#!/usr/bin/env node
/**
 * Backtest runner — v2 §0.1/§0.3.
 *
 * Runs a forecasting engine over the resolved-question bank and reports the
 * Brier score (mean squared error of probabilities vs 0/1 resolutions),
 * calibration buckets, cost and duration. Deterministic scoring, no LLM judge.
 *
 * Engine contract (eval/backtest-engines.mjs):
 *   async forecast(question, ctx) → { probability: number, costUsd?: number,
 *                                     searches?: number, reasoning?: string }
 * `question` carries `forecastDueDate` — engines MUST bound retrieval to
 * documents published before it (leakage rule).
 *
 * Usage:
 *   node eval/backtest-run.mjs --engine coin [--bank eval/backtest/questions-30.json]
 *     [--limit 30] [--out eval/backtest/runs/run-<ts>.json] [--resume]
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { ENGINES } from './backtest-engines.mjs';

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}
const ENGINE = arg('engine', 'coin');
const BANK = arg('bank', 'eval/backtest/questions-30.json');
const LIMIT = Number(arg('limit', 0));
const OUT = arg('out', null);

// Network noise (socket closes, HTTP2 stream errors, late rejections)
// must never kill a multi-hour paid run — log and continue. Anything else
// still crashes.
const NET_ERR = /UND_ERR_SOCKET|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|other side closed|socket hang up/i;
process.on('uncaughtException', err => {
  const msg = `${err?.code ?? ''} ${err?.message ?? err}`;
  if (NET_ERR.test(msg)) { console.error(`[backtest] swallowed provider socket error: ${msg.slice(0, 120)}`); return; }
  console.error(err); process.exit(1);
});
process.on('unhandledRejection', err => {
  const msg = `${(err)?.code ?? ''} ${(err)?.message ?? err}`;
  if (NET_ERR.test(msg)) { console.error(`[backtest] swallowed late rejection: ${msg.slice(0, 120)}`); return; }
  console.error(err); process.exit(1);
});

const engine = ENGINES[ENGINE];
if (!engine) { console.error(`unknown engine "${ENGINE}" — have: ${Object.keys(ENGINES).join(', ')}`); process.exit(2); }

const bank = JSON.parse(readFileSync(BANK, 'utf8'));
const instantiate = (q, text) => String(text ?? '').replaceAll('{resolution_date}', q.resolutionDate).replaceAll('{forecast_due_date}', q.forecastDueDate);
// Reference value at the forecast date (ForecastBench "freeze value"): the
// market price for market questions, the latest observed value for data
// series. Leaderboard LLM runs receive it; withholding it measured the
// engine on a harder task than its references (market Brier 0.40 > coin flip).
// --no-freeze reproduces the old condition as an ablation.
const NO_FREEZE = process.argv.includes('--no-freeze');
const freezeLine = q => {
  if (NO_FREEZE || typeof q.freezeValue !== 'number') return '';
  const what = q.freezeExplanation || (q.domain === 'market' ? 'The market price.' : 'The latest observed value.');
  return `\n\nREFERENCE VALUE AT FORECAST DATE (${q.forecastDueDate}): ${q.freezeValue} — ${what}`;
};
const bankQuestions = bank.questions.map(q => ({
  ...q,
  question: instantiate(q, q.question),
  background: instantiate(q, q.background) + freezeLine(q),
  resolutionCriteria: instantiate(q, q.resolutionCriteria),
}));
const questions = LIMIT > 0 ? bankQuestions.slice(0, LIMIT) : bankQuestions;
console.log(`[backtest] engine=${ENGINE} n=${questions.length} bank=${BANK}`);

const CONCURRENCY = Math.max(1, Number(arg('concurrency', 1)));
const QUESTION_TIMEOUT_MS = Number(arg('question-timeout-ms', 15 * 60 * 1000));
const RESUME = process.argv.includes('--resume');
const results = [];
let costUsd = 0;
if (RESUME && OUT) {
  try {
    const prior = JSON.parse(readFileSync(OUT, 'utf8'));
    for (const r of prior.results ?? []) {
      if (!r?.id || r.p === null || results.some(x => x.id === r.id)) continue;
      results.push(r);
      costUsd += r.costUsd ?? 0;
    }
    if (results.length) console.log(`[backtest] resume: ${results.length} prior results loaded from ${OUT}`);
  } catch { /* no usable checkpoint — start fresh */ }
}
function checkpoint() {
  if (!OUT) return;
  try {
    const scored = results.filter(r => r.p !== null);
    const brier = scored.reduce((sm, r) => sm + (r.p - r.y) ** 2, 0) / Math.max(1, scored.length);
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify({ engine: ENGINE, bank: BANK, n: questions.length, scored: scored.length, partial: true, brier: +brier.toFixed(4), results }, null, 2));
  } catch { /* checkpoint best-effort */ }
}
const t0 = Date.now();
const doneIds = new Set(results.map(r => r.id));
const queue = questions.filter(q => !doneIds.has(q.id));
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  for (let q; (q = queue.shift());) {
    try {
      const fp = engine.forecast(q, { dueDate: q.forecastDueDate });
      // Swallow late rejections — a timed-out engine rejecting after the
      // race resolved crashes Node on unhandled rejection.
      fp.catch(() => {});
      const r = await Promise.race([
        fp,
        new Promise((_, rej) => setTimeout(() => rej(new Error('question timeout')), QUESTION_TIMEOUT_MS)),
      ]);
      const p = Math.min(0.97, Math.max(0.03, Number(r.probability)));
      results.push({ id: q.id, p, y: q.resolvedTo, costUsd: r.costUsd ?? 0, searches: r.searches ?? 0, reasoning: r.reasoning ?? null });
      costUsd += r.costUsd ?? 0;
      console.log(`  ✓ ${q.id} p=${p.toFixed(2)} y=${q.resolvedTo} ($${(r.costUsd ?? 0).toFixed(3)}) [${results.length}/${questions.length}]`);
      checkpoint();
    } catch (err) {
      results.push({ id: q.id, p: null, y: q.resolvedTo, error: String(err?.message ?? err).slice(0, 200) });
      console.log(`  ✗ ${q.id} — ${String(err?.message ?? err).slice(0, 120)}`);
      checkpoint();
    }
  }
}));

const scored = results.filter(r => r.p !== null);
const brier = scored.reduce((s, r) => s + (r.p - r.y) ** 2, 0) / Math.max(1, scored.length);

// Calibration: 10 buckets, mean predicted vs observed frequency.
const buckets = Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, n: 0, pSum: 0, ySum: 0 }));
for (const r of scored) {
  const b = buckets[Math.min(9, Math.floor(r.p * 10))];
  b.n++; b.pSum += r.p; b.ySum += r.y;
}
const calibration = buckets.filter(b => b.n > 0).map(b => ({
  lo: +b.lo.toFixed(1), n: b.n, meanP: +(b.pSum / b.n).toFixed(3), freqY: +(b.ySum / b.n).toFixed(3),
}));

const report = {
  engine: ENGINE, bank: BANK, n: questions.length, scored: scored.length,
  failed: results.length - scored.length,
  brier: +brier.toFixed(4),
  costUsd: +costUsd.toFixed(3),
  durationMs: Date.now() - t0,
  calibration,
  results,
};

console.log(`[backtest] brier=${report.brier} scored=${report.scored}/${report.n} cost=$${report.costUsd} ${(report.durationMs / 1000).toFixed(0)}s`);
for (const c of calibration) console.log(`  p∈[${c.lo},${(c.lo + 0.1).toFixed(1)}) n=${c.n} meanP=${c.meanP} freq=${c.freqY}`);

if (OUT) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2));
  console.log(`[backtest] wrote ${OUT}`);
}
process.exit(0);
