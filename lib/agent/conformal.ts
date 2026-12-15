/**
 * Split-conformal threshold calibration for the cross-encoder reranker
 * (P0 source-integrity, étape 1 — method: arXiv 2511.17908).
 *
 * Reranker raw scores are NOT calibrated and vary per query ("The Magnitude
 * Mirage", arXiv 2609.15578) — a fixed threshold is unsound. Split-conformal
 * turns the score into a distribution-free guarantee: on a held-out labeled
 * calibration set, nonconformity = 1 − score; the threshold is the
 * ⌈(n+1)(1−α)⌉-th smallest nonconformity among the n RELEVANT sources.
 * A relevant source is then kept with probability ≥ 1−α (marginal, finite
 * sample) — recall-side protection, the safe direction for a corpus screen.
 *
 * Calibration data comes from the étape-5 labeled set, split by disjoint
 * topics (no leakage). Until that set exists the module runs on a
 * conservative recall-prior cold start, flagged as such in stats.
 */

export const CONFORMAL_ALPHA = 0.1;

/** Quantile index per the split-conformal coverage guarantee. */
export function conformalQuantileRank(n: number, alpha: number): number {
  return Math.min(n, Math.ceil((n + 1) * (1 - alpha)));
}

/**
 * Score threshold τ from the relevance scores of calibration-positive
 * (relevant) sources: keep iff score ≥ τ. Nonconformity of a relevant
 * source is 1 − score; τ = 1 − q where q is the ⌈(n+1)(1−α)⌉-th smallest
 * nonconformity — equivalently the (n − rank + 1)-th smallest score.
 */
export function calibrateThreshold(relevantScores: number[], alpha: number = CONFORMAL_ALPHA): number | null {
  const xs = relevantScores.filter((s) => Number.isFinite(s)).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const rank = conformalQuantileRank(xs.length, alpha);
  // nonconformities sorted ascending = scores sorted descending; the rank-th
  // smallest nonconformity corresponds to the rank-th LARGEST score.
  const sortedDesc = [...xs].sort((a, b) => b - a);
  const idx = Math.min(sortedDesc.length - 1, rank - 1);
  const q = 1 - sortedDesc[idx];
  return Math.max(0, Math.min(1, 1 - q));
}

const CALIBRATION_PATH = 'data/calibration/rerank-v1.jsonl';
let calibCache: number[] | null | undefined;

/**
 * Load calibration-positive reranker scores from the v1 blind-labeled set
 * (data/calibration/rerank-v1.jsonl — rows carry {label, score}; only
 * Claude+Kimi agreeing pairs are stored). fs runtime read — never a bundled
 * require. null when absent/unreadable (cold start), cached per process.
 */
export function loadCalibrationScores(path: string = CALIBRATION_PATH): number[] | null {
  if (path === CALIBRATION_PATH && calibCache !== undefined) return calibCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const nodePath = require('path');
    const raw = fs.readFileSync(nodePath.resolve(process.cwd(), path), 'utf-8');
    const scores: number[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (row.label === true && Number.isFinite(row.score)) scores.push(row.score);
      } catch { /* skip corrupt line — calibration must never crash the pipeline */ }
    }
    const out = scores.length > 0 ? scores : null;
    if (path === CALIBRATION_PATH) calibCache = out;
    return out;
  } catch {
    if (path === CALIBRATION_PATH) calibCache = null;
    return null;
  }
}

/** Test-only: reset the process-level calibration cache. */
export function resetCalibrationCache(): void { calibCache = undefined; }

/**
 * Active threshold. Cold start (no étape-5 calibration yet): 0.05 recall-prior
 * — deliberately permissive so precision is enforced by the downstream gray-zone
 * LLM opinion and the topical guard while recall stays protected; the conformal
 * guarantee replaces it as soon as a calibration file lands. The value is a
 * RECALL-side prior, never a precision claim.
 */
export function activeRerankThreshold(calibrationRelevantScores?: number[]): { threshold: number; source: 'conformal' | 'cold-start-recall-prior'; alpha: number } {
  const scores = calibrationRelevantScores ?? loadCalibrationScores() ?? undefined;
  const t = scores && calibrateThreshold(scores);
  if (t != null) return { threshold: t, source: 'conformal', alpha: CONFORMAL_ALPHA };
  return { threshold: 0.05, source: 'cold-start-recall-prior', alpha: CONFORMAL_ALPHA };
}
