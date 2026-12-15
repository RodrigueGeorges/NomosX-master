/**
 * PUBLISHABLE CORE — the "write what you found" terminal path.
 *
 * Research-team logic (StatefulDiscovery, EMNLP 2026 — evidence-calibrated
 * claim formation): a research team never walks away empty-handed after the
 * work is done. When the gate fails after repairs are exhausted, the correct
 * scientific move is NOT abandonment — it is extracting the strongest claim
 * the gathered evidence strictly supports, published at the honestly
 * calibrated tier. Only corrupted evidence (fabricated, off-topic) justifies
 * walking away — everything else has a publishable core.
 *
 * INTEGRATION MODE: measurement-first, per repo discipline (form-grid: "run
 * for measurement, promotion happens only after evidence"). The pass runs on
 * terminal-held candidates, records what it WOULD salvage into
 * stats.publishableCore, and does NOT mutate the artifact. Promotion to an
 * active rewrite+rebind path happens after measured verdicts on live runs
 * show the extraction is sound. NOMOSX_SALVAGE_PASS=0 disables entirely.
 *
 * The extraction is deliberately cross-family: the analyst chain is glm/kimi,
 * so the salvager runs on claude-opus (the independent strongest judge).
 */

import { callLLM } from '../llm/unified-llm';
import { parseJson } from './json-utils';

export interface PublishableCoreInput {
  question: string;
  boundThesis?: string;
  forecastQuestion?: string;
  /** Gate failure types — the diagnosis of WHY the artifact cannot publish as-is. */
  failedChecks: string[];
  trustScore: number;
  qualityScore: number;
  /** Evidence inventory — reader-extracted claims or top source abstracts.
   *  This is the material the core must be extracted FROM; never invented. */
  evidenceDigest: string;
  runId?: string;
}

export interface PublishableCoreVerdict {
  /** Does a publishable core exist in this material at all? false = genuinely
   *  corrupt/empty evidence — the human-equivalent "do not publish" case. */
  salvageable: boolean;
  /** The strongest claim the evidence strictly supports — narrower or
   *  differently-scoped than the bound thesis. Empty when not salvageable. */
  coreClaim?: string;
  /** How the core relates to the original ambition. */
  scopeRelation?: 'narrower' | 'reangled' | 'descriptive_only' | 'none';
  /** Honest calibration tier the core could publish at. */
  suggestedTier?: 'standard' | 'preliminary' | 'exploratory';
  /** What the artifact rewrite must change to carry the core claim — compact
   *  instructions for the (future) active rewrite path. */
  rewriteDirectives?: string;
  /** Why nothing is salvageable — corruption diagnosis. */
  rejectReason?: string;
  costUsd?: number;
}

const SALVAGE_SYSTEM = `You are the editor-in-chief of a think-tank, final review. A research note has FAILED the publication gate after all repairs. A real research team never abandons completed work — it asks: what is the STRONGEST claim this evidence strictly supports, and publishes that, honestly labeled.

Your task: extract the publishable core, or certify that none exists.

Rules:
- The core claim must be supported STRICTLY by the evidence inventory provided — no inference beyond it, no outside knowledge.
- Narrowing is the expected move: a broad causal thesis usually degrades to a narrower conditional or descriptive claim that IS supported.
- "Descriptive_only" means the evidence supports no causal/forecast claim but does support a factual mapping — a legitimate think-tank genre.
- salvageable=false ONLY when the evidence itself is corrupt: off-topic, fabricated, or too thin to support ANY factual claim. Weak evidence for the original thesis is NOT a reason to reject — it is the normal case.
- Be ruthless on support, generous on scope: a modest true claim beats an ambitious false one.

Output strict JSON:
{
  "salvageable": true|false,
  "coreClaim": "<the strongest strictly-supported claim, one sentence>",
  "scopeRelation": "narrower|reangled|descriptive_only|none",
  "suggestedTier": "standard|preliminary|exploratory",
  "rewriteDirectives": "<what the note must change to carry this claim — sections to cut, framings to invert, cautions to add, 2-4 sentences>",
  "rejectReason": "<only when salvageable=false>"
}`;

/**
 * Extract the publishable core from a gate-failed run's material.
 * Bounded: one opus call, hard cost cap, never throws — failure = no verdict,
 * never a fabricated salvage.
 */
export async function extractPublishableCore(input: PublishableCoreInput): Promise<PublishableCoreVerdict | null> {
  if (process.env.NOMOSX_SALVAGE_PASS === '0') return null;
  if (!input.evidenceDigest || input.evidenceDigest.trim().length < 200) {
    return {
      salvageable: false,
      rejectReason: 'evidence inventory absent or thinner than any claim requires',
    };
  }
  try {
    const raw = await callLLM({
      task: 'final_judge',
      jsonMode: true,
      temperature: 0.2,
      maxTokens: 900,
      maxCostUsd: 0.15,
      runId: input.runId,
      messages: [
        { role: 'system', content: SALVAGE_SYSTEM },
        {
          role: 'user',
          content: `RESEARCH QUESTION: ${input.question}
BOUND THESIS (the claim that failed): ${input.boundThesis ?? '(none recorded)'}
${input.forecastQuestion ? `FORECAST QUESTION: ${input.forecastQuestion}\n` : ''}GATE FAILURES: ${input.failedChecks.join(', ') || '(none recorded)'}
TRUST: ${input.trustScore} | QUALITY: ${input.qualityScore}

EVIDENCE INVENTORY (the only material you may use):
${input.evidenceDigest.slice(0, 12000)}`,
        },
      ],
    });
    const content = typeof raw === 'string' ? raw : String((raw as { content?: string })?.content ?? '');
    const parsed = parseJson<PublishableCoreVerdict>(content);
    if (!parsed || typeof parsed.salvageable !== 'boolean') return null;
    return { ...parsed, costUsd: (raw as { costUsd?: number })?.costUsd };
  } catch {
    return null; // salvage unavailable — terminal path unaffected, never fabricated
  }
}
