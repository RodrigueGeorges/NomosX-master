/**
 * SIGNAL TRACKER — measurement of whether emitted signals are CONSUMED.
 *
 * 2026 trajectory research (95 failed runs, arXiv 2611.13254): "in 72% of
 * failed runs the trajectory already contained evidence against the error
 * before the failure; in 88% of those no agent acted on it." The NomosX
 * pipeline emits rich signals — pruning-gate warnings, blackboard source-gap
 * requests, critic repair feedback — but nothing measures whether downstream
 * stages ACT on them or merely pass them by.
 *
 * Measurement-first per repo discipline: zero behaviour change. Signals are
 * recorded in stats.signals with their consumption lifecycle; post-run
 * analysis reads the consumed/emitted ratio per signal type. Promotion to
 * active enforcement (e.g. blocking progression while a critical signal is
 * unconsumed) happens only after the measured ratio shows where the leaks
 * actually are. NOMOSX_SIGNAL_TRACKING=0 disables.
 */

export interface TrackedSignal {
  type: string;          // 'blackboard_gap' | 'critic_feedback' | 'pruning_warning' | ...
  summary: string;       // bounded human-readable content
  emittedAt: number;
  emittedBy: string;     // stage that raised it
  consumedBy?: string;   // stage that demonstrably acted on it
  consumedAt?: number;
}

interface SignalStore {
  signals: TrackedSignal[];
}

function store(stats: Record<string, unknown>): SignalStore | null {
  if (process.env.NOMOSX_SIGNAL_TRACKING === '0') return null;
  if (!stats) return null;
  const anyStats = stats as { signals?: SignalStore };
  if (!anyStats.signals) anyStats.signals = { signals: [] };
  return anyStats.signals;
}

/** Record a signal emission. Bounded: cap 200 signals per run — beyond that
 *  the run is noise anyway and memory matters more. Never throws. */
export function emitSignal(
  stats: Record<string, unknown> | undefined,
  type: string,
  summary: string,
  emittedBy: string,
): void {
  try {
    if (!stats) return;
    const s = store(stats);
    if (!s || s.signals.length >= 200) return;
    s.signals.push({
      type,
      summary: summary.slice(0, 240),
      emittedAt: Date.now(),
      emittedBy,
    });
  } catch { /* measurement must never break the measured */ }
}

/** Mark outstanding signals of a type as consumed by a downstream stage.
 *  Consumption means the stage demonstrably USED the signal content — not
 *  that it ran afterwards. Caller vouches for the use. */
export function consumeSignals(
  stats: Record<string, unknown> | undefined,
  type: string,
  consumedBy: string,
  /** optional matcher — consume only signals whose summary overlaps */
  match?: string,
): number {
  try {
    if (!stats) return 0;
    const s = store(stats);
    if (!s) return 0;
    let n = 0;
    for (const sig of s.signals) {
      if (sig.type !== type || sig.consumedBy) continue;
      if (match && !sig.summary.toLowerCase().includes(match.toLowerCase().slice(0, 40))) continue;
      sig.consumedBy = consumedBy;
      sig.consumedAt = Date.now();
      n++;
    }
    return n;
  } catch {
    return 0;
  }
}

/** Post-run ratio — read from stats.signals at analysis time. */
export function signalConsumptionReport(stats: Record<string, unknown> | undefined): Record<string, { emitted: number; consumed: number }> {
  const out: Record<string, { emitted: number; consumed: number }> = {};
  try {
    const s = (stats as { signals?: SignalStore } | undefined)?.signals;
    for (const sig of s?.signals ?? []) {
      if (!out[sig.type]) out[sig.type] = { emitted: 0, consumed: 0 };
      out[sig.type].emitted++;
      if (sig.consumedBy) out[sig.type].consumed++;
    }
  } catch { /* non-fatal */ }
  return out;
}
