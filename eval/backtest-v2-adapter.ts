/**
 * v2 backtest adapter — research (bounded to forecastDueDate) + 5-member
 * forecast + aggregation. This is what replaces v1.
 */
import { research } from '../lib/v2/research';
import { forecast as aggregate } from '../lib/v2/forecast';
import type { BankQuestion } from './backtest-v1-adapter';

export async function forecast(q: BankQuestion) {
  const dossier = await research(q.question, { beforeDate: q.forecastDueDate, runId: `bt-${q.id}` });
  const agg = await aggregate(q.question, dossier);
  return {
    probability: agg.probability,
    costUsd: dossier.costUsd + agg.costUsd,
    searches: dossier.sources.length,
    reasoning: `spread=${agg.spread.toFixed(2)} gaps=[${dossier.gaps.join(',')}] sup=${agg.supervisorUsed}`,
  };
}
