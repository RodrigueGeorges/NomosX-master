/**
 * Targeted editorial-field regeneration.
 *
 * When the deterministic rendered-contract check finds a missing element, the
 * pipeline must not regenerate the whole analysis. This module makes one
 * bounded structured call for only the missing fields, validates the patch
 * deterministically, and lets the caller re-render. Unsupported quantitative
 * facts are never invented: fields are omitted when the evidence digest does
 * not support them.
 */

import { callLLM } from '../llm/unified-llm';
import { parseJson } from './json-utils';

export interface TargetedEditorialPatch {
  actorMap?: Array<{ actor: string; stake: string; leverage: string; position?: string; commitment?: string }>;
  recommendations?: { shortTerm?: string[]; mediumTerm?: string[]; longTerm?: string[] };
  whatToWatch?: { conditional?: Array<{ signal: string; pIfObserved: number }> };
  baseRate?: { referenceClass: string; frequency: string; period: string; source: string };
  inBrief?: string[];
}

const FIELD_BY_ELEMENT: Record<string, Array<keyof TargetedEditorialPatch>> = {
  actor_map: ['actorMap'],
  decision_consequences: ['recommendations'],
  watch_indicators: ['whatToWatch'],
  base_rate: ['baseRate'],
  bottom_line: ['inBrief'],
};

function hasValidSrc(text: string, sourceCount: number): boolean {
  return [...String(text ?? '').matchAll(/\[SRC-(\d+)\]/g)].some(m => {
    const n = Number(m[1]);
    return n >= 1 && n <= sourceCount;
  });
}

export function validateTargetedEditorialPatch(raw: unknown, missing: string[], sourceCount: number): TargetedEditorialPatch {
  if (!raw || typeof raw !== 'object') return {};
  const input = raw as Record<string, any>;
  const patch: TargetedEditorialPatch = {};
  const wants = (field: keyof TargetedEditorialPatch) => missing.some(m => (FIELD_BY_ELEMENT[m] ?? []).includes(field));

  if (wants('actorMap') && Array.isArray(input.actorMap)) {
    const rows = input.actorMap
      .filter((a: any) => a && typeof a === 'object')
      .map((a: any) => ({
        actor: String(a.actor ?? '').trim(),
        stake: String(a.stake ?? '').trim(),
        leverage: String(a.leverage ?? '').trim(),
        position: String(a.position ?? '').trim() || undefined,
        commitment: String(a.commitment ?? '').trim() || undefined,
      }))
      .filter(a => a.actor.length > 1 && a.stake.length > 3 && a.leverage.length > 3)
      .filter(a => hasValidSrc(`${a.stake} ${a.leverage} ${a.commitment ?? ''}`, sourceCount))
      .slice(0, 6);
    if (rows.length >= 2) patch.actorMap = rows;
  }

  if (wants('recommendations') && input.recommendations && typeof input.recommendations === 'object') {
    const cleanList = (v: any) => Array.isArray(v)
      ? v.map(x => String(x ?? '').trim()).filter(x => x.length > 24 && hasValidSrc(x, sourceCount)).slice(0, 3)
      : [];
    const rec = {
      shortTerm: cleanList(input.recommendations.shortTerm),
      mediumTerm: cleanList(input.recommendations.mediumTerm),
      longTerm: cleanList(input.recommendations.longTerm),
    };
    if (rec.shortTerm.length + rec.mediumTerm.length + rec.longTerm.length >= 2) patch.recommendations = rec;
  }

  if (wants('whatToWatch') && input.whatToWatch && Array.isArray(input.whatToWatch.conditional)) {
    const conditional = input.whatToWatch.conditional
      .filter((s: any) => s && typeof s === 'object')
      .map((s: any) => ({ signal: String(s.signal ?? '').trim(), pIfObserved: Number(s.pIfObserved) }))
      .filter((s: { signal: string; pIfObserved: number }) => s.signal.length >= 18 && Number.isFinite(s.pIfObserved) && s.pIfObserved >= 0 && s.pIfObserved <= 1)
      .slice(0, 5);
    if (conditional.length > 0) patch.whatToWatch = { conditional };
  }

  if (wants('baseRate') && input.baseRate && typeof input.baseRate === 'object') {
    const br = {
      referenceClass: String(input.baseRate.referenceClass ?? '').trim(),
      frequency: String(input.baseRate.frequency ?? '').trim(),
      period: String(input.baseRate.period ?? '').trim(),
      source: String(input.baseRate.source ?? '').trim(),
    };
    if (br.referenceClass.length > 4 && br.frequency.length > 1 && br.period.length > 1 && hasValidSrc(br.source, sourceCount)) {
      patch.baseRate = br;
    }
  }

  if (wants('inBrief') && Array.isArray(input.inBrief)) {
    const inBrief = input.inBrief.map(x => String(x ?? '').trim()).filter(x => x.length > 40).slice(0, 5);
    if (inBrief.length >= 2) patch.inBrief = inBrief;
  }

  return patch;
}

export function targetedPatchHasContent(patch: TargetedEditorialPatch): boolean {
  return Boolean(
    patch.actorMap?.length ||
    patch.recommendations ||
    patch.whatToWatch?.conditional?.length ||
    patch.baseRate ||
    patch.inBrief?.length
  );
}

export async function regenerateMissingEditorialFields(input: {
  question: string;
  analysis: Record<string, any>;
  missing: string[];
  sourceCount: number;
  language?: 'en' | 'fr';
  maxCostUsd?: number;
}): Promise<{ patch: TargetedEditorialPatch; costUsd: number; requestedFields: string[] }> {
  const fields = [...new Set(input.missing.flatMap(m => FIELD_BY_ELEMENT[m] ?? []))];
  if (fields.length === 0) return { patch: {}, costUsd: 0, requestedFields: [] };

  const a = input.analysis;
  const evidenceDigest = [
    `VERDICT: ${String(a.verdict ?? '').slice(0, 900)}`,
    `ANCHORING: ${String(a.anchoringBasis ?? '').slice(0, 1200)}`,
    `KEY FINDINGS: ${(Array.isArray(a.keyFindings) ? a.keyFindings : []).slice(0, 8).join(' | ')}`.slice(0, 1600),
    `CAUSAL CHAIN: ${(Array.isArray(a.causalChain) ? a.causalChain : []).slice(0, 8).map((l: any) => `${l.claim ?? ''} — ${l.evidence ?? ''}`).join(' | ')}`.slice(0, 1800),
    `EXISTING WATCH: ${JSON.stringify(a.whatToWatch ?? {}).slice(0, 900)}`,
  ].join('\n');

  const response = await callLLM({
    messages: [{
      role: 'user',
      content: `You are patching a think-tank note after deterministic structure control. Produce ONLY the missing structured fields requested below. Do not rewrite the analysis. Do not invent facts. Every factual field must cite in-range evidence using [SRC-N]. If evidence is insufficient, omit that field.

QUESTION: ${input.question}
SOURCE COUNT: ${input.sourceCount}
LANGUAGE: ${input.language === 'fr' ? 'French' : 'English'}
REQUESTED FIELDS: ${fields.join(', ')}

EVIDENCE DIGEST:
${evidenceDigest}

Return strict JSON with only these possible keys:
{
  "actorMap": [{"actor":"", "stake":"... [SRC-N]", "leverage":"... [SRC-N]", "position":"supports|opposes|ambivalent", "commitment":"... [SRC-N]"}],
  "recommendations": {"shortTerm":["... [SRC-N]"], "mediumTerm":["... [SRC-N]"], "longTerm":["... [SRC-N]"]},
  "whatToWatch": {"conditional":[{"signal":"dated observable trigger", "pIfObserved":0.0}]},
  "baseRate": {"referenceClass":"", "frequency":"", "period":"", "source":"[SRC-N]"},
  "inBrief": ["paragraph", "paragraph"]
}

Rules: actorMap needs 2-6 rows; recommendations need concrete decision consequences; conditional probabilities must be numbers in [0,1].`,
    }],
    temperature: 0.1,
    jsonMode: true,
    maxTokens: 1800,
    task: 'auto_revision',
    maxCostUsd: input.maxCostUsd ?? 0.012,
  });
  const parsed = parseJson(response.content);
  return {
    patch: validateTargetedEditorialPatch(parsed, input.missing, input.sourceCount),
    costUsd: response.costUsd ?? 0,
    requestedFields: fields,
  };
}
