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

// Baseline: market prior — uses freeze_datetime_value from the bank when
// present. NOTE: the "-llm" question sets ship it as null (human-tournament
// sets only), so this degrades to coin — the real external bar is the
// ForecastBench leaderboard (see eval/v2-audit.md §2).
const market = {
  name: 'market',
  forecast: async (q) => {
    const v = typeof q.freezeValue === 'number' ? q.freezeValue : null;
    return { probability: v ?? 0.5 };
  },
};

// v1: the existing agentic-forecaster ensemble (3 families, iterative,
// question+background cards — no live retrieval). Loaded under tsx only.
const v1 = {
  name: 'v1',
  forecast: async (q) => {
    const m = await import('./backtest-v1-adapter.ts');
    return (m.forecast ?? m.default?.forecast)(q);
  },
};

// v2: research dossier (date-bounded tools) + 5-member aggregate.
const v2 = {
  name: 'v2',
  forecast: async (q) => {
    const m = await import('./backtest-v2-adapter.ts');
    return (m.forecast ?? m.default?.forecast)(q);
  },
};

export const ENGINES = { coin, market, v1, v2 };
