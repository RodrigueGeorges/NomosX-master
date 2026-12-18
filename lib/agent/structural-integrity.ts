/**
 * Structural integrity — deterministic gate control (user directive 2026-12-18).
 *
 * The four STRUCTURAL jury criteria are verifiable without an LLM, so they
 * become a deterministic gate check instead of a calibration target:
 *   - scenario_probability: scenarios carry percentages/intervals
 *   - counter_evidence: contrary evidence is structurally discussed
 *   - required_elements: actor mapping or base-rate/reference-class present
 *   - ranked_sources: citations exist in ANY format (format-level only —
 *     semantic relevance is integrity-v1's job, not this check's)
 *
 * The three judgment criteria (falsifiable_thesis, conclusions_bounded,
 * decision_ready) stay with the LLM jury — they require reading, not pattern
 * matching. decision_ready structural detection exists here for information
 * but is NOT enforced at the gate (the jury owns it).
 *
 * Detector discipline: every rule is conservative — it fires only on
 * structural absence or overt signal, so a fired rule is a real defect.
 * Vocabulary covers both note generations (current mono-criteria sections
 * AND legacy format: Controversies/Recommendations/Stakeholders).
 */

export interface StructuralIntegrityResult {
  passed: boolean;
  failures: string[];
  details: Record<string, { ok: boolean; evidence: string }>;
}

function scenarioSection(html: string): string | null {
  const m = html.match(/<h[12][^>]*>[^<]*[Ss]cenario[^<]*<\/h[12]>([\s\S]*?)(?=<h[12]|$)/);
  return m ? m[1] : null;
}

/** Individual detectors — exported for tests and the calibration labeler. */
export const STRUCTURAL_DETECTORS = {
  scenario_probability(html: string): { ok: boolean; evidence: string } {
    const section = scenarioSection(html);
    if (!section) return { ok: false, evidence: 'no scenario section found' };
    const hasPct = /\d+(\.\d+)?\s*%/.test(section);
    return hasPct
      ? { ok: true, evidence: 'scenario section carries percentages' }
      : { ok: false, evidence: 'scenario section without any percentage — probabilities absent' };
  },

  counter_evidence(html: string): { ok: boolean; evidence: string } {
    const present = /<h[12][^>]*>[^<]*([Cc]ounter|against|[Oo]bjection|contrary|[Cc]ontrovers|[Ll]imitation|[Dd]issent|[Cc]ritique)/.test(html);
    return present
      ? { ok: true, evidence: 'contrary-discussion section present' }
      : { ok: false, evidence: 'no counter-evidence/controversies/limitations section under any name' };
  },

  required_elements(html: string): { ok: boolean; evidence: string } {
    // The criterion requires BOTH — actor mapping AND quantitative grounding
    // in a reference class. The calibration test proved the floor version
    // (either/or) vacuous: stripping the actor map left the check green.
    // Fires when either element is absent — that IS the defect, per the criterion.
    const hasActors = /<h[12][^>]*>[^<]*([Aa]ctor|[Ss]takeholder)/.test(html);
    const hasBaseRate = /base.?rate|reference class|historical frequenc|precedent/i.test(html);
    const ok = hasActors && hasBaseRate;
    return ok
      ? { ok: true, evidence: 'actor mapping + base rate/reference class present' }
      : { ok: false, evidence: `missing: ${[hasActors ? null : 'actor mapping', hasBaseRate ? null : 'base rate/reference class'].filter(Boolean).join(' + ')}` };
  },

  ranked_sources(html: string): { ok: boolean; evidence: string } {
    const srcN = (html.match(/\[SRC-\d+\]/g) ?? []).length;
    const num = (html.match(/\[\d+\]/g) ?? []).length;
    const hrefs = (html.match(/href=/g) ?? []).length;
    const total = srcN + num + hrefs;
    return total >= 3
      ? { ok: true, evidence: `${total} citation markers across formats` }
      : { ok: false, evidence: `only ${total} citation markers in any format — citation-bare` };
  },
} as const;

export type StructuralCriterion = keyof typeof STRUCTURAL_DETECTORS;

export function checkStructuralIntegrity(html: string): StructuralIntegrityResult {
  const details: StructuralIntegrityResult['details'] = {};
  const failures: string[] = [];
  for (const [cid, detector] of Object.entries(STRUCTURAL_DETECTORS)) {
    const r = detector(html);
    details[cid] = r;
    if (!r.ok) failures.push(cid);
  }
  return { passed: failures.length === 0, failures, details };
}
