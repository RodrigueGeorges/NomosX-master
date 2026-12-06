/**
 * Domain calibration — the calibration step that was never wired.
 *
 * platt-calibration.ts has fitPlatt, but nothing ever called calibrateFamily
 * / setFamilyPlatt: every forecast went out through the identity map. Per-
 * model-family fits need per-family votes, which predictions do not store.
 * What predictions DO store is the published probability, the research
 * domain and the resolved outcome — exactly what a hierarchical Platt fit
 * needs.
 *
 * Measured on 573 resolved ForecastBench questions (scripts/sim/
 * validate_forecast_methods.py): global Platt −0.8 % Brier, hierarchical
 * per-source Platt −4.4 % (0.1171 → 0.1119), out of fold.
 *
 * Hierarchy: one global fit (≥ 30 resolved), then per-domain fits (≥ 30)
 * shrunk toward the global one with λ = n / (n + 100). Below the thresholds
 * the identity map stays — no borrowed curve is ever applied.
 */

import { fitPlatt, applyPlatt, PLATT_IDENTITY, MIN_FIT_SAMPLES, type PlattParams } from './platt-calibration';
import { captureInput } from './frozen-inputs';

export interface ResolvedForecast { p: number; y: 0 | 1; domain?: string | null }

export interface DomainCalibration {
  global: PlattParams;
  byDomain: Record<string, PlattParams>;
  n: number;
  fittedAt: string;
}

export const SHRINK_K = 100;
const TTL_MS = 6 * 60 * 60 * 1000;

let cache: { value: DomainCalibration; at: number } | null = null;

export function fitDomainCalibration(rows: ResolvedForecast[]): DomainCalibration {
  const valid = rows.filter(r => Number.isFinite(r.p) && r.p > 0 && r.p < 1 && (r.y === 0 || r.y === 1));
  const global = fitPlatt(valid.map(({ p, y }) => ({ p, y }))) ?? PLATT_IDENTITY;
  const byDomain: Record<string, PlattParams> = {};
  if (global.n >= MIN_FIT_SAMPLES) {
    const groups = new Map<string, ResolvedForecast[]>();
    for (const r of valid) {
      const d = (r.domain ?? '').trim().toLowerCase();
      if (!d) continue;
      groups.set(d, [...(groups.get(d) ?? []), r]);
    }
    for (const [d, g] of groups) {
      const local = fitPlatt(g.map(({ p, y }) => ({ p, y })));
      if (!local) continue;
      const lam = local.n / (local.n + SHRINK_K);
      byDomain[d] = {
        a: Math.round((global.a * (1 - lam) + local.a * lam) * 1000) / 1000,
        b: Math.round((global.b * (1 - lam) + local.b * lam) * 1000) / 1000,
        n: local.n,
      };
    }
  }
  return { global, byDomain, n: valid.length, fittedAt: new Date().toISOString() };
}

export function paramsFor(cal: DomainCalibration | null, domain?: string | null): PlattParams {
  if (!cal) return PLATT_IDENTITY;
  const d = (domain ?? '').trim().toLowerCase();
  return (d && cal.byDomain[d]) || cal.global;
}

export function calibrateProbability(p: number, cal: DomainCalibration | null, domain?: string | null): number {
  return applyPlatt(p, paramsFor(cal, domain));
}

/** Resolved published forecasts → calibration. Only forecasts whose
 *  probability came from the forecasters ('swarm') teach calibration; a
 *  tier-table lookup says nothing about them. Cached 6 h; frozen for
 *  record/replay; any DB failure returns null (identity). */
export async function loadDomainCalibration(force = false): Promise<DomainCalibration | null> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.value;
  try {
    const value = await captureInput('calibration:domain', async () => {
      const { prisma } = await import('../db');
      const rows = await prisma.prediction.findMany({
        where: { status: { in: ['CONFIRMED', 'REFUTED'] }, probability: { not: null }, probabilitySource: 'swarm' },
        select: { probability: true, status: true, domain: true },
      });
      return fitDomainCalibration(rows.map((r: { probability: number | null; status: string; domain: string | null }) => ({
        p: r.probability as number, y: (r.status === 'CONFIRMED' ? 1 : 0) as 0 | 1, domain: r.domain,
      })));
    });
    cache = { value, at: Date.now() };
    return value;
  } catch {
    return null;
  }
}

/** Test hook. */
export function resetDomainCalibrationCache(): void { cache = null; }
