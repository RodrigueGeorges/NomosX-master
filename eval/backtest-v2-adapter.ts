/**
 * v2 backtest adapter — research (bounded to forecastDueDate) + 5-member
 * forecast + aggregation. This is what replaces v1.
 */
import { readFileSync } from 'node:fs';
import { research } from '../lib/v2/research';
import { forecast as aggregate, setPlattParams, setMemberWeights } from '../lib/v2/forecast';
import type { BankQuestion } from './backtest-v1-adapter';

// Load the fitted Platt params once — eval/platt-fit.mjs regenerates them
// after each bank run; absent file = identity calibration.
try {
  const p = JSON.parse(readFileSync('eval/backtest/platt.json', 'utf8'));
  setPlattParams(p.a, p.b, p.families);
} catch { /* no params yet */ }

// Member weights fitted by eval/member-fit.mjs — absent = uniform.
try {
  const w = JSON.parse(readFileSync('eval/backtest/member-weights.json', 'utf8'));
  if (w.weights) setMemberWeights(w.weights);
} catch { /* no weights yet */ }

export async function forecast(q: BankQuestion) {
  // fred question ids embed the exact resolution series key — part of the
  // question itself, not leakage.
  const seriesKey = q.id.startsWith('fred:') ? q.id.slice(5)
    : q.id.startsWith('dbnomics:') ? `dbn:${q.id.slice(9)}` : undefined;
  const dossier = await research(q.question, { beforeDate: q.forecastDueDate, runId: `bt-${q.id}`, seriesKey });
  const agg = await aggregate(q.question, dossier, { asOf: q.forecastDueDate, family: (q as any).domain });
  return {
    probability: agg.probability,
    costUsd: dossier.costUsd + agg.costUsd,
    searches: dossier.sources.length,
    // Per-member probabilities ride in reasoning — enables member-level
    // Brier analysis to pick the real 5th member (spec §3.1).
    reasoning: JSON.stringify({
      spread: +agg.spread.toFixed(3), rawMean: +agg.rawMean.toFixed(4), gaps: dossier.gaps, sup: agg.supervisorUsed,
      belief: dossier.belief ? +dossier.belief.probability.toFixed(3) : null,
      members: Object.fromEntries(agg.members.map(m => [m.member, m.probability])),
      baseRates: Object.fromEntries(agg.members.map(m => [m.member, m.baseRate])),
      served: Object.fromEntries(agg.members.map(m => [m.member, `${m.servedProvider ?? m.provider}/${m.servedModel ?? 'failed'}`])),
      toolCounts: dossier.toolCounts,
      sourceMix: dossier.sources.reduce((acc, s) => { acc[s.source] = (acc[s.source] ?? 0) + 1; return acc; }, {} as Record<string, number>),
    }),
  };
}
