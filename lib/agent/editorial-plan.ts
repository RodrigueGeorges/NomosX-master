/**
 * Deterministic editorial plan imposed before analyst pass 3.
 *
 * The pass-3 writer used to discover the seven required elements while
 * drafting. This plan is built from the pass-1/pass-2 evidence maps first:
 * every element carries the [SRC-N] evidence and quantitative material that
 * may support it. Unsupported elements become targeted NOT_REACHED research
 * requests before pass 3, not post-render surprises.
 */

import type { FrictionMap, StressTestMap } from './analyst-multipass';

export type EditorialPlanElementId =
  | 'bottom_line'
  | 'base_rate'
  | 'quantitative_core'
  | 'actor_map'
  | 'tipping_points'
  | 'watch_indicators'
  | 'decision_consequences';

export interface EditorialPlanElement {
  id: EditorialPlanElementId;
  label: string;
  evidenceRefs: string[];
  quantitativeSeries: string[];
  supported: boolean;
  researchQuery?: string;
}

export interface EditorialResearchRequest {
  element: EditorialPlanElementId;
  query: string;
  reason: string;
}

export interface EditorialPlan {
  elements: EditorialPlanElement[];
  missing: EditorialPlanElement[];
  researchRequests: EditorialResearchRequest[];
  promptBlock: string;
}

const SRC_RE = /\[SRC-(\d+)\]/g;
const FIGURE_RE = /(\d[\d\s,.]*\d|\d)\s?(%|percent|bn\b|billion|million|trillion|USD|EUR|GBP|CHF|JPY|CNY|kg|tCO2|MtCO2|Mt\b|GW|MW|TWh|barrels?|ppm|ppb|bps|basis points|index points?|x\b|times\b)/i;
const ACTOR_RE = /\b(government|regulator|central bank|commission|court|ministry|agency|parliament|firm|company|industry|coalition|army|military|armed group|voters?|union|congress|senate|gouvernement|régulateur|banque centrale|commission|cour|ministère|agence|parlement|entreprise|industrie|coalition|armée|électeurs|syndicat)\b/i;

function srcRefs(text: string): string[] {
  return [...new Set([...String(text ?? '').matchAll(SRC_RE)].map(m => `[SRC-${m[1]}]`))];
}

function uniqueRefs(texts: string[]): string[] {
  return [...new Set(texts.flatMap(srcRefs))].sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
}

function quantitative(texts: string[]): string[] {
  return [...new Set(texts.filter(t => FIGURE_RE.test(t) && srcRefs(t).length > 0).map(t => t.trim().slice(0, 240)))].slice(0, 8);
}

function compact(texts: string[], n = 4): string[] {
  return [...new Set(texts.map(t => String(t ?? '').trim()).filter(t => t.length > 20))].slice(0, n);
}

function element(
  id: EditorialPlanElementId,
  label: string,
  evidenceTexts: string[],
  question: string,
  queryTail: string,
  quantitativeTexts: string[] = [],
  minimumRefs = 1,
): EditorialPlanElement {
  const evidenceRefs = uniqueRefs(evidenceTexts);
  const quantitativeSeries = quantitative(quantitativeTexts.length ? quantitativeTexts : evidenceTexts);
  const supported = evidenceRefs.length >= minimumRefs;
  return {
    id,
    label,
    evidenceRefs,
    quantitativeSeries,
    supported,
    ...(supported ? {} : { researchQuery: `${question} ${queryTail}`.replace(/\s+/g, ' ').slice(0, 220) }),
  };
}

export function buildEditorialPlan(input: {
  question: string;
  frictionMap: FrictionMap;
  stressTestMap: StressTestMap;
}): EditorialPlan {
  const { question, frictionMap, stressTestMap } = input;
  const mechanisms = frictionMap.mechanisms ?? [];
  const surviving = new Set(stressTestMap.survivingMechanisms ?? []);
  const survivingMechanisms = surviving.size > 0 ? mechanisms.filter(m => surviving.has(m.id)) : mechanisms;
  const strongestIds = new Set([...(stressTestMap.strongestChain?.presentFactIds ?? []), ...(stressTestMap.strongestChain?.mechanismIds ?? [])]);
  const strongestMechanisms = strongestIds.size > 0 ? mechanisms.filter(m => strongestIds.has(m.id)) : survivingMechanisms;

  const mechText = (m: FrictionMap['mechanisms'][number]) => [
    m.description, m.crossDomainEffects, m.trajectoryHint,
    ...(m.sources ?? []), ...(m.dataPoints ?? []),
  ].filter(Boolean).join('\n');
  const dataTexts = [
    ...(frictionMap.dataLandscape?.quantitativeFindings ?? []),
    ...(frictionMap.dataLandscape?.activeDynamics ?? []),
    ...(frictionMap.dataLandscape?.projectionsInLiterature ?? []),
  ];
  const allMechanismTexts = mechanisms.map(mechText);
  const survivingTexts = survivingMechanisms.map(mechText);
  const strongestTexts = strongestMechanisms.map(mechText);

  const actorTexts = allMechanismTexts.filter(t => ACTOR_RE.test(t));
  const tippingTexts = [
    ...(frictionMap.collisions ?? []).map(c => `${c.friction}\n${(c.sources ?? []).join(' ')}`),
    ...(stressTestMap.mechanismAssessments ?? [])
      .filter(a => a.verdict !== 'holds' || a.hostileExpertObjection)
      .map(a => `${a.hostileExpertObjection}\n${a.reasoning}`),
  ];
  const trajectoryTexts = compact(mechanisms.map(m => `${m.trajectoryHint ?? ''}\n${(m.sources ?? []).join(' ')}`));
  const decisionTexts = allMechanismTexts.filter(t => /policy|regulat|market|budget|decision|election|court|implementation|politique|marché|budget|décision|tribunal/i.test(t));
  const baseRateTexts = dataTexts.concat(allMechanismTexts).filter(t =>
    /base rate|reference class|comparable cases?|historical frequency|since \d{4}|\b\d+\s+(?:of|out of|sur)\s+\d+|taux de base|classe de référence|cas comparables/i.test(t)
  );

  const elements: EditorialPlanElement[] = [
    element('bottom_line', 'synthesis up front', strongestTexts.length ? strongestTexts : survivingTexts, question, 'central causal mechanism evidence'),
    element('base_rate', 'base rate with named reference class', baseRateTexts, question, 'historical base rate frequency comparable cases reference class'),
    element('quantitative_core', 'quantitative core', dataTexts.concat(allMechanismTexts), question, 'quantitative series figures units time periods primary data', dataTexts.concat(mechanisms.flatMap(m => m.dataPoints ?? [])), 1),
    element('actor_map', 'actor map', actorTexts, question, 'key actors incentives leverage binding commitments', actorTexts, 1),
    element('tipping_points', 'tipping points', tippingTexts, question, 'alternative scenarios tipping points threshold reversal'),
    element('watch_indicators', 'dated watch indicators including conditional signals', trajectoryTexts, question, 'dated observable indicators signposts monitoring triggers', trajectoryTexts, 1),
    element('decision_consequences', 'decision consequences', decisionTexts, question, 'decision implications policy actions recommendations'),
  ];

  const missing = elements.filter(e => !e.supported);
  const researchRequests: EditorialResearchRequest[] = missing.map(e => ({
    element: e.id,
    query: e.researchQuery!,
    reason: `Required editorial element unsupported before pass 3: ${e.label}`,
  }));

  const lines = elements.map(e => {
    const refs = e.evidenceRefs.length ? e.evidenceRefs.join(' ') : 'NO IN-CORPUS PROOF';
    const series = e.quantitativeSeries.length ? `\n  quantitative material: ${e.quantitativeSeries.slice(0, 3).join(' | ')}` : '';
    return `- ${e.id}: ${e.label}\n  evidence: ${refs}${series}`;
  }).join('\n');
  const promptBlock = `MANDATORY EDITORIAL PLAN (deterministic — built before pass 3)
Fill EVERY element below in the structured JSON. Use only the listed [SRC-N] evidence; if an element says NO IN-CORPUS PROOF, do not invent it — state the gap narrowly in evidenceAssessment.gaps and use any targeted evidence appended to the corpus.
${lines}`;

  return { elements, missing, researchRequests, promptBlock };
}
