/**
 * Backtest engines — pluggable forecast(question) implementations.
 *
 * Each engine receives a bank question:
 *   { id, source, domain, question, background, resolutionCriteria, url,
 *     forecastDueDate, resolutionDate, resolvedTo }
 * and must return { probability, costUsd?, searches?, reasoning? }.
 *
 * LEAKAGE RULE: engines must retrieve only documents published BEFORE
 * question.forecastDueDate. Tools take a beforeDate param for this.
 */

// Baseline: constant 0.5 — the sanity floor (Brier 0.25).
const coin = { name: 'coin', forecast: async () => ({ probability: 0.5 }) };

// Baseline: market prior — uses the community/market snapshot embedded in
// the bank when present (freeze_datetime_value), else 0.5. Upper reference:
// beating this is the real bar.
const market = {
  name: 'market',
  forecast: async (q) => {
    const v = typeof q.freezeValue === 'number' ? q.freezeValue : null;
    return { probability: v ?? 0.5 };
  },
};

export const ENGINES = { coin, market };
