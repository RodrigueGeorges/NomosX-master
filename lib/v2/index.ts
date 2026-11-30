/**
 * v2 orchestrator — one question in, a verified note + registered
 * forecast out. Six controls, one per step; ~30-40 model calls.
 *
 *   question → research(dossier) → forecast(aggregate) → write(note)
 *            → verify(verdict) → registry
 *
 * The dispatcher wires this in §6 — Temporal/DB/render/publish reuse the
 * existing layer; this module is transport-agnostic.
 */

import { research, type Dossier } from './research';
import { forecast, type AggregateResult } from './forecast';
import { writeNote, type V2Note } from './write';
import { verifyNote, type VerifyResult } from './verify';

export interface V2RunResult {
  question: string;
  dossier: Dossier;
  aggregate: AggregateResult;
  note: V2Note | null;
  verify: VerifyResult | null;
  probability: number;
  totalCostUsd: number;
  durationMs: number;
  verdict: 'publish' | 'held';
}

const MAX_USD = 2.5;

export async function runV2(question: string, opts: { beforeDate?: string; writeNote?: boolean; runId?: string } = {}): Promise<V2RunResult> {
  const t0 = Date.now();
  const dossier = await research(question, { beforeDate: opts.beforeDate, runId: opts.runId });
  const aggregate = await forecast(question, dossier, { asOf: opts.beforeDate });
  let totalCostUsd = dossier.costUsd + aggregate.costUsd;
  let note: V2Note | null = null;
  let verify: VerifyResult | null = null;

  if (opts.writeNote !== false && totalCostUsd < MAX_USD) {
    note = await writeNote(question, dossier, aggregate);
    totalCostUsd += note.costUsd;
    if (totalCostUsd < MAX_USD) {
      verify = await verifyNote(question, note, dossier, aggregate);
      totalCostUsd += verify.costUsd;
    }
  }

  return {
    question, dossier, aggregate, note, verify,
    probability: aggregate.probability,
    totalCostUsd, durationMs: Date.now() - t0,
    verdict: verify?.verdict ?? 'held',
  };
}
