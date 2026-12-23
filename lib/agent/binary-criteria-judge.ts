/**
 * BINARY CRITERIA JUDGE — think-tank final-control grid (Claude review, lot E).
 *
 * Eight yes/no criteria graded ONE BY ONE by an LLM from a DIFFERENT family
 * than the producer (self-preference bias: a judge favors its own family up
 * to ~50% on rubric criteria). Runs in SHADOW mode by default — verdicts are
 * persisted to stats.binaryCriteriaJudge for measurement; enforcement is
 * opt-in via NOMOSX_BINARY_JUDGE=enforce once shadow data justifies it.
 *
 * The deterministic binary-gate (binary-gate.ts) keeps owning the hard
 * evidence checks; this judge grades what only a reader can assess —
 * thesis falsifiability, argument quality, decision usefulness, format.
 */

import { callLLM } from '../llm/unified-llm';
import type { LLMFamily, LLMProvider } from '../llm/unified-llm';
import { parseJson } from './json-utils';

export interface CriteriaJudgment {
  id: string;
  label: string;
  passed: boolean;
  reason: string;
}

export interface BinaryJudgeResult {
  criteria: CriteriaJudgment[];
  passedCount: number;
  total: number;
  allPassed: boolean;
  costUsd: number;
  judgeFamily?: string;
  judgeProvider?: string;
  error?: string;
}

export const CRITERIA_LABELS: Record<string, string> = {
  falsifiable_thesis: 'Thesis is a falsifiable, dated claim (not a topic)',
  scenario_probability: 'Central scenario carries a probability and an interval',
  required_elements: 'The mandatory analytical elements are present (base rate, quantitative core, actor map, tipping points, watch indicators, decision consequences)',
  ranked_sources: 'Each substantive section rests on at least one high-authority source',
  counter_evidence: 'Contrary sources are discussed, not merely cited',
  conclusions_bounded: 'Conclusions do not exceed the evidence; projections are labeled',
  decision_ready: 'A decision-maker knows what to do or watch',
  format_style: 'Fixed format and style rules respected',
};

/**
 * Expert guidance per criterion (DEER, 2026): telling the judge WHAT counts
 * and WHERE to look raised judge-human correlation 0.64 → 0.75, while finer
 * rubrics alone lowered it. Each line names the section the renderer emits.
 */
export const CRITERIA_GUIDANCE: Record<string, string> = {
  falsifiable_thesis: 'Look at the verdict and the in-brief bottom line. PASS if one sentence states a claim with a date or horizon that a future observation could prove wrong. A topic sentence or a hedge with no horizon is a FAIL.',
  scenario_probability: 'PASS if scenarios carry probabilities AND ranges or intervals. This accepts EITHER a central scenario with probability+interval OR several concurrent scenarios each quantified with probability ranges forming a coherent set. Probabilities without intervals are a FAIL.',
  required_elements: 'Six elements, each findable by its section: base rate (a reference class with a frequency), quantitative core (≥3 figures with units, or a computed exhibit), actor map (a table or list of named actors with what they want and their lever), tipping points (named thresholds or alternative scenarios with what would tip them), watch indicators (≥2 observable signals), decision consequences (recommendations or decision triggers). PASS only if all six are present; name the missing ones in the reason. RENDERED CONTRACT telemetry, when given, is a deterministic scan of these sections — trust its presence verdicts and grade their substance.',
  ranked_sources: 'PASS if each substantive section (evidence, causal chain, anchoring) cites at least one primary or institutional source (official data, peer-reviewed, international organisation). Sections resting only on news or blogs are a FAIL.',
  counter_evidence: 'Look at objections, rejected alternatives and evidence assessment. PASS if at least one contrary source or argument is stated AND answered. A citation with no discussion is a FAIL.',
  conclusions_bounded: 'PASS if projections are labelled as projections ("we project", "our central scenario") and no causal or numerical claim goes beyond what the cited evidence states.',
  decision_ready: 'Look at the in-brief, the decision act and the watch section. PASS if a decision-maker can name, after reading, at least one action to take or one signal to watch with what it would change. A conditional signal ("If X → 72%") is the strongest form. Generic advice ("monitor developments") is a FAIL.',
  format_style: 'PASS if the note follows a stable structure (bottom line first, sections in order, sources listed) without marketing tone, filler or repeated paragraphs.',
};

const JUDGE_SYSTEM = `You are a hostile acquisition editor at a top-tier think tank. You grade a finished research note on EIGHT binary criteria — one verdict each, no partial credit, no averages.

Rules:
- Grade ONLY what the text actually contains. If evidence for a criterion is absent, the answer is NO — absence of proof is a fail, not a pass.
- You did not write this note and owe it nothing. Your job is to find the reason to kill it.
- For each criterion output {"id": "<criterion_id>", "pass": true|false, "reason": "<one sentence>"}.
- Output ONLY valid JSON: {"criteria": [...8 objects in the given order...], "overall_note": "<one sentence>"}`;

/**
 * Strip HTML to judgeable prose without losing the decision layer.
 *
 * The first implementation cut at 14k characters. Position-first briefs put
 * watch indicators, objections and recommendations near the END of a 40k+
 * character document, so the hostile judge correctly failed required_elements
 * and decision_ready on content it had never been shown. The judge does not
 * need the full bibliography inline — keep a compact excerpt for source
 * authority — but it must see the complete editorial arc. When an artifact is
 * still too large, preserve the beginning and the end rather than only the
 * head.
 */
export function htmlToProse(html: string, maxChars = 50000): string {
  const references = html.match(/<section\b[^>]*class=(["'])[^"']*references-section[^"']*\1[^>]*>[\s\S]*?<\/section\s*>/i)?.[0] ?? '';
  const withoutApparatus = html.replace(
    /<section\b[^>]*class=(["'])[^"']*(?:references-section|nx-adversarial-review|colophon)[^"']*\1[^>]*>[\s\S]*?<\/section\s*>/gi,
    ' ',
  );
  const clean = (input: string) => input
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

  const body = clean(withoutApparatus);
  const bibliography = clean(references).slice(0, 2500);
  const prose = bibliography
    ? `${body}\n\nBIBLIOGRAPHY EXCERPT (source authority only): ${bibliography}`
    : body;
  if (prose.length <= maxChars) return prose;
  const headChars = Math.floor(maxChars * 0.65);
  const tailChars = maxChars - headChars - 24;
  return `${prose.slice(0, headChars)}\n…[middle elided]…\n${prose.slice(-tailChars)}`;
}

/** A4 — single-criterion judgment: the verdict is the FIRST TOKEN (YES/NO).
 *  Truncation-proof by construction (220-token budget, 1-token verdict),
 *  4B-local-juror capable, clean distillation data (B3). */
const JUDGE_SYSTEM_MONO = `You are a hostile acquisition editor at a top-tier think tank grading ONE binary criterion on a finished research note — no partial credit.

Rules:
- Grade ONLY what the text actually contains. If evidence for the criterion is absent, the answer is NO — absence of proof is a fail, not a pass.
- You did not write this note and owe it nothing. Your job is to find the reason to kill it.
- OUTPUT CONTRACT: the very first token of your reply is the single word YES or NO. Then exactly one short justification sentence. No JSON, no markdown, no preamble. YES means the criterion is satisfied.`;

export async function judgeOneCriterion(
  criterionId: string,
  input: {
    html: string; question: string; producerFamily?: LLMFamily;
    context?: Record<string, unknown>; runId?: string; provider?: LLMProvider;
    forceEndpoint?: string; forceModel?: string; disableThinking?: boolean;
  },
  prose: string, contextLines: string,
): Promise<CriteriaJudgment & { errored?: boolean; costUsd?: number; effectiveFamily?: string; judgeProvider?: string }> {
  try {
    const res = await callLLM({
      task: 'fact_check',
      producerFamily: input.producerFamily,
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.forceEndpoint ? { forceEndpoint: input.forceEndpoint } : {}),
      ...(input.forceModel ? { forceModel: input.forceModel } : {}),
      ...(input.disableThinking ? { disableThinking: input.disableThinking } : {}),
      temperature: 0,
      timeoutMs: 220_000,
      // 220 truncated every reasoning-model juror: thinking burns the budget
      // before the YES/NO token (measured live 2026-12-15: glm-5.3 content-empty
      // at low budgets, deepseek 202 reasoning tokens on a trivial prompt).
      // The answer itself is ~10 tokens — the headroom is for the trace.
      maxTokens: 2000,
      runId: input.runId,
      traceName: 'judge_criterion:' + criterionId,
      messages: [
        { role: 'system', content: JUDGE_SYSTEM_MONO },
        { role: 'user', content: 'RESEARCH QUESTION: ' + input.question + '\n\n' + (contextLines ? 'RUN TELEMETRY (context only):\n' + contextLines + '\n\n' : '') + 'GRADE EXACTLY ONE CRITERION:\n' + criterionId + ' — ' + CRITERIA_LABELS[criterionId] + '\nGUIDANCE: ' + CRITERIA_GUIDANCE[criterionId] + '\n\nNOTE TO GRADE:\n' + prose + '\n\nAnswer with the single word YES or NO as the very first token, then one short justification sentence. YES means the criterion is satisfied.' },
      ],
    });
    const text = (res.content || '').trim();
    // \b fails when the juror concatenates the justification without whitespace
    // (measured in calibration 2026-12-15: qwen answers "YESThe note…" — \b sees
    // no boundary before an uppercase letter). Accept YES/NO followed by anything
    // that is not a lowercase letter — no real justification continues in lowercase
    // without a space, and no English verdict-word starts with YES/NO + uppercase.
    const m = text.match(/^(YES|NO)(?![a-z])/i);
    if (!m) {
      return { id: criterionId, label: CRITERIA_LABELS[criterionId], passed: false, reason: 'unparseable verdict: ' + text.slice(0, 80), errored: true, costUsd: res.costUsd ?? 0 };
    }
    return {
      id: criterionId, label: CRITERIA_LABELS[criterionId],
      passed: m[1].toUpperCase() === 'YES',
      reason: text.replace(/^(YES|NO)(?![a-z])[.:—–\-\s]*/i, '').slice(0, 300) || m[1].toUpperCase(),
      costUsd: res.costUsd ?? 0,
      effectiveFamily: res.effectiveFamily ?? res.family,
      judgeProvider: res.provider,
    };
  } catch (err) {
    return { id: criterionId, label: CRITERIA_LABELS[criterionId], passed: false, reason: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200), errored: true, costUsd: 0 };
  }
}

export async function judgeBinaryCriteria(input: {
  html: string;
  question: string;
  /** Family that produced the note — the judge MUST come from another family. */
  producerFamily?: LLMFamily;
  /** Compact run telemetry the judge may use as context (not as proof). */
  context?: Record<string, unknown>;
  runId?: string;
  /** Force one judge provider (jury members). Omitted → opposite-family routing. */
  provider?: LLMProvider;
  /** Freepool seat pinning: specific endpoint + model (jury independence is
   *  at the model-family level, not the host). */
  forceEndpoint?: string;
  forceModel?: string;
  disableThinking?: boolean;
}): Promise<BinaryJudgeResult | null> {
  const criteriaIds = Object.keys(CRITERIA_LABELS);
  const contextLines = input.context
    ? Object.entries(input.context)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v).slice(0, 300) : String(v).slice(0, 300)}`)
        .join('\n')
    : '';

  const proseForMono = htmlToProse(input.html);
  if (process.env.NOMOSX_JUDGE_MONO !== '0') {
    // Serialized criteria per seat (measured 2026-12-23): parallel criteria
    // race on the freepool host — TPM pacing queues them and the timeout
    // clock aborts queued calls before they transmit, so a parallel seat
    // loses most of its votes. Serial costs ~70s × 8 per slow seat but every
    // call genuinely reaches the model. Seats still run in parallel with
    // each other (distinct families/endpoints in the healthy case).
    const settledMono: Awaited<ReturnType<typeof judgeOneCriterion>>[] = [];
    for (const id of criteriaIds) {
      settledMono.push(await judgeOneCriterion(id, input, proseForMono, contextLines));
    }
    const monoCost = settledMono.reduce((s, c) => s + (c.costUsd ?? 0), 0);
    const allErrored = settledMono.every(c => c.errored);
    // Errored criteria (provider timeout/exhaustion, unparseable verdict) are
    // EXCLUDED from the vote, never counted as NO — live evidence v11: google
    // 429-storm + freepool 240s timeouts produced a fake 1/8 verdict where
    // every genuine vote was YES. Availability is not evidence against the
    // note; the jury aggregation treats missing criteria as unvoted and the
    // quorum/unavailable logic decides whether a verdict can statue at all.
    const criteriaMono: CriteriaJudgment[] = settledMono.filter(c => !c.errored).map(({ errored: _e, costUsd: _c, ...c }) => c);
    const passedMono = criteriaMono.filter(c => c.passed).length;
    const firstValidMono = settledMono.find(c => !c.errored);
    return {
      criteria: allErrored ? [] : criteriaMono,
      passedCount: passedMono,
      total: criteriaIds.length,
      allPassed: criteriaMono.length === criteriaIds.length && passedMono === criteriaMono.length,
      costUsd: monoCost,
      judgeFamily: (firstValidMono?.effectiveFamily ?? undefined) as never,
      judgeProvider: firstValidMono?.judgeProvider ?? undefined,
      error: allErrored ? 'all criterion calls errored' : undefined,
    };
  }
  try {
    const res = await callLLM({
      task: 'fact_check', // verification task → opposite-family routing applies
      producerFamily: input.producerFamily,
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.forceEndpoint ? { forceEndpoint: input.forceEndpoint } : {}),
      ...(input.forceModel ? { forceModel: input.forceModel } : {}),
      ...(input.disableThinking ? { disableThinking: input.disableThinking } : {}),
      jsonMode: true,
      temperature: 0,
      // 8 criteria × verdict+reason ≈ 150-250 output tokens each — 1200 truncated
      // mid-JSON deterministically (v8 root cause: anthropic non-parseable in
      // jsonMode on every jury vote, jury dead at 1/3 twice despite self-heal).
      maxTokens: 4000,
      runId: input.runId,
      traceName: 'binary_criteria_judge',
      messages: [
        { role: 'system', content: JUDGE_SYSTEM },
        {
          role: 'user',
          content: `RESEARCH QUESTION: ${input.question}\n\n${contextLines ? `RUN TELEMETRY (context only — verify against the text):\n${contextLines}\n\n` : ''}CRITERIA (grade each, in order — the guidance says what counts and where to look):\n${criteriaIds.map((id, i) => `${i + 1}. ${id} — ${CRITERIA_LABELS[id]}\n   GUIDANCE: ${CRITERIA_GUIDANCE[id]}`).join('\n')}\n\nNOTE TO GRADE:\n${htmlToProse(input.html)}`,
        },
      ],
    });

    const parsed = parseJson(res.content) as { criteria?: Array<{ id?: string; pass?: boolean; reason?: string }>; overall_note?: string } | null;
    const byId = new Map((parsed?.criteria ?? []).map(c => [c.id, c]));
    const criteria: CriteriaJudgment[] = criteriaIds.map(id => {
      const c = byId.get(id);
      return {
        id,
        label: CRITERIA_LABELS[id],
        // Missing/unparseable criterion = fail-closed.
        passed: c?.pass === true,
        reason: typeof c?.reason === 'string' ? c.reason.slice(0, 300) : 'no verdict returned',
      };
    });
    const passedCount = criteria.filter(c => c.passed).length;
    return {
      criteria,
      passedCount,
      total: criteria.length,
      allPassed: passedCount === criteria.length,
      costUsd: res.costUsd ?? 0,
      judgeFamily: (res.effectiveFamily ?? res.family) as never,
      judgeProvider: res.provider,
    };
  } catch (err) {
    return {
      criteria: [],
      passedCount: 0,
      total: criteriaIds.length,
      allPassed: false,
      costUsd: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}


// ── Jury ────────────────────────────────────────────────────────────────────
// One hostile judge grading eight criteria in one call is noisy at the
// criterion level (reliability is item-specific, not model-level; majority
// voting across judges helps with diminishing returns — RuVerBench 2026).
// The jury runs up to three judges from distinct families, never the
// producer's, and takes a per-criterion majority. A tie or a single valid
// vote fails closed, like a missing verdict.

export const DEFAULT_JURY: LLMProvider[] = ['google', 'freepool']; // v13: deepseek revoked, kimi reserved, glm=producer

/** A jury seat: provider + optional freepool endpoint/model pinning. Jury
 *  independence is enforced at the MODEL family level — two seats on one
 *  host (NIM) are independent iff their model families differ. */
export interface JurySeat {
  provider: LLMProvider;
  forceEndpoint?: string;
  forceModel?: string;
  disableThinking?: boolean;
  label: string;
  /** Endpoint failover for quota-dead primaries — measured 2026-12-23:
   *  openrouter free dies on 429 free-models-per-day mid-run while the same
   *  model keeps serving on NIM (independent quota). Same family, different
   *  host — independence is preserved because the FAMILY is what matters. */
  fallbackEndpoint?: string;
  fallbackModel?: string;
}

/** User directive 2026-12-15: GLM-5.3, Nemotron 3 Ultra, Qwen4-35B (thinking
 *  OFF — it burns the answer budget), MiniMax M3.1 Flash. NO Kimi (reserved
 *  for final_judge), NO DeepSeek (the analyst's family — self-judgment).
 *  The three NIM seats share one host but are three distinct model families. */
export const DEFAULT_JURY_SEATS: JurySeat[] = [
  // v13 regime (directive 2026-12-19): GLM EXCLUDED — it is now the producer
  // family (self-judgment). Exactly three seats, three distinct families:
  // nemotron (OpenRouter free), qwen (NIM, thinking off), minimax (NIM).
  // NIM deconcentration (user directive 2026-12-15): nemotron rides OpenRouter,
  // leaving at most 2 seats dependent on the nvidia host. OpenRouter's :free
  // slug proxies the same Nvidia upstream but rate-limits independently.
  { provider: 'freepool', forceEndpoint: 'openrouter', forceModel: 'nvidia/nemotron-3-ultra-550b-a55b:free', disableThinking: true, label: 'nemotron-3-ultra-or' },  // fallback REMOVED (user directive 2026-12-24): lightning-30b hallucinates — a hallucinating juror is worse than a dead seat
  { provider: 'freepool', forceEndpoint: 'nvidia', forceModel: 'qwen/qwen4-35b-a3b', disableThinking: true, label: 'qwen4-35b-nothink' },
  // minimax-m3.1-flash REMOVED 2026-12-23: the model exists in the NIM catalog
  // but never answers — every call aborts at the 90s endpoint ceiling even
  // solo with a 300s request budget (probe log scripts/minimax-probe.log).
  // A dead seat is not a neutral seat: its 8 serialized failures would occupy
  // the shared nvidia TPM pacing lane and starve the live families. Until a
  // third independent family is servable, the jury runs at quorum-2.

];

/** The effective model family a seat will vote from — deterministic when the
 *  model is pinned, provider-level otherwise. */
export function seatFamily(seat: JurySeat): string {
  if (seat.forceModel) {
    const m = seat.forceModel.toLowerCase();
    if (m.includes('qwen')) return 'qwen';
    if (m.includes('nemotron')) return 'nemotron';
    if (m.includes('minimax')) return 'minimax';
    if (m.includes('deepseek')) return 'deepseek';
    if (m.includes('glm')) return 'glm';
    if (m.includes('kimi')) return 'kimi';
  }
  return seat.provider as string;
}

/** Seat-level availability: a pinned freepool seat needs its endpoint key;
 *  a direct seat needs the provider configured (same check as before). */
export function isSeatAvailable(seat: JurySeat, env: NodeJS.ProcessEnv = process.env): boolean {
  if (seat.forceEndpoint) {
    const ENDPOINT_KEYS: Record<string, string> = {
      nvidia: 'NVIDIA_API_KEY', groq: 'GROQ_API_KEY', cerebras: 'CEREBRAS_API_KEY',
      openrouter: 'OPENROUTER_API_KEY', mistral: 'MISTRAL_API_KEY', gemini: 'GOOGLE_API_KEY', cohere: 'COHERE_API_KEY',
    };
    if (seat.forceEndpoint === 'ollama') return true; // keyless local floor
    const key = ENDPOINT_KEYS[seat.forceEndpoint];
    return key ? !!env[key] : false;
  }
  return isJurorAvailable(seat.provider, env);
}

/** Seat selection with substitution, mirroring selectJuryMembers semantics:
 *  skip the producer family (at MODEL level) and unavailable seats. */
export function selectJurySeats(
  producerFamily: LLMFamily | undefined,
  size = 4,
  seats: JurySeat[] = DEFAULT_JURY_SEATS,
  env: NodeJS.ProcessEnv = process.env,
): { seats: JurySeat[]; substitutions: string[] } {
  const picked: JurySeat[] = [];
  const substitutions: string[] = [];
  const seenFamilies = new Set<string>();
  for (const seat of seats) {
    if (picked.length >= size) break;
    const fam = seatFamily(seat);
    if (producerFamily && fam === (producerFamily as string)) {
      substitutions.push(`${seat.label} skipped — same family as producer (${fam})`);
      continue;
    }
    if (seenFamilies.has(fam)) {
      substitutions.push(`${seat.label} skipped — duplicate family ${fam}`);
      continue;
    }
    if (!isSeatAvailable(seat, env)) {
      substitutions.push(`${seat.label} unavailable (skipped)`);
      continue;
    }
    seenFamilies.add(fam);
    picked.push(seat);
  }
  return { seats: picked, substitutions };
}

/** NOMOSX_JUDGE_POOL=deepseek,google,glm overrides the pool — e.g. to drop
 *  anthropic while calibrating against Claude-made reference labels. */
export function juryPool(): LLMProvider[] {
  const raw = process.env.NOMOSX_JUDGE_POOL;
  if (!raw) return DEFAULT_JURY;
  const pool = raw.split(',').map(x => x.trim()).filter(Boolean) as LLMProvider[];
  return pool.length > 0 ? pool : DEFAULT_JURY;
}

export function juryProviders(producerFamily: LLMFamily | undefined, size = 3, pool: LLMProvider[] = juryPool()): LLMProvider[] {
  return pool.filter(p => p !== (producerFamily as string)).slice(0, size);
}

/** Provider → env key presence check for pre-vote availability. freepool is
 *  available when ANY of its endpoint keys exists. */
const JUROR_ENV_KEYS: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY', google: 'GOOGLE_API_KEY', deepseek: 'DEEPSEEK_API_KEY',
  glm: 'GLM_API_KEY', kimi: 'KIMI_API_KEY', openai: 'OPENAI_API_KEY',
};
const FREEPOOL_ENDPOINT_KEYS = ['GROQ_API_KEY', 'CEREBRAS_API_KEY', 'NVIDIA_API_KEY', 'OPENROUTER_API_KEY', 'MISTRAL_API_KEY', 'GOOGLE_API_KEY', 'COHERE_API_KEY', 'HF_TOKEN'];

export function isJurorAvailable(provider: LLMProvider, env: NodeJS.ProcessEnv = process.env): boolean {
  const preSuspended = (env.LLM_PRE_SUSPENDED ?? 'anthropic,google').split(',').map(s => s.trim());
  if (preSuspended.includes(provider)) return false;
  if (provider === 'freepool') return FREEPOOL_ENDPOINT_KEYS.some(k => !!env[k]);
  const key = JUROR_ENV_KEYS[provider];
  return key ? !!env[key] : false;
}

/** Pre-vote jury selection with substitution: walk the pool skipping the
 *  producer family AND unavailable jurors — a dead juror is replaced by the
 *  next reserve family BEFORE the vote (a real jury seats alternates, it
 *  does not vote short-handed when substitutes exist). Returns the seated
 *  members plus the substitution log. */
export function selectJuryMembers(
  producerFamily: LLMFamily | undefined,
  size = 3,
  pool: LLMProvider[] = juryPool(),
  env: NodeJS.ProcessEnv = process.env,
): { members: LLMProvider[]; substitutions: string[] } {
  const members: LLMProvider[] = [];
  const substitutions: string[] = [];
  for (const candidate of pool) {
    if (members.length >= size) break;
    if (candidate === (producerFamily as string)) continue;
    if (isJurorAvailable(candidate, env)) {
      members.push(candidate);
    } else {
      substitutions.push(`${candidate} unavailable (skipped)`);
    }
  }
  return { members, substitutions };
}

/** A juror whose provider is down fails over along the cross-family chain
 *  and can land on another juror's family: two votes from one model are not
 *  independent. Keep the first valid vote per effective family. */
export function dedupeJurors(results: BinaryJudgeResult[]): BinaryJudgeResult[] {
  const seen = new Set<string>();
  return results.map(r => {
    if (r.error || r.criteria.length === 0) return r;
    const fam = r.judgeFamily ?? r.judgeProvider ?? '';
    if (fam && seen.has(fam)) return { ...r, criteria: [], error: `duplicate juror family ${fam}` };
    if (fam) seen.add(fam);
    return r;
  });
}

/** Independence enforcement: a juror whose effective family IS the producer's
 *  family is the producer judging itself (self-preference bias — the reason
 *  the jury exists). This happens when failover along the cross-family chain
 *  lands a juror on the producer's family: the seat was independent, the vote
 *  is not. Excluded votes never count toward quorum — a self-judged note is
 *  worse than no verdict at all (jury_unavailable, retriable). */
export function enforceJuryIndependence(
  results: BinaryJudgeResult[],
  producerFamily: LLMFamily | undefined,
): BinaryJudgeResult[] {
  if (!producerFamily) return results;
  return results.map(r => {
    if (r.error || r.criteria.length === 0) return r;
    const fam = r.judgeFamily ?? r.judgeProvider ?? '';
    if (fam && fam === (producerFamily as string)) {
      return { ...r, criteria: [], error: `juror effective family == producer family (${fam}) — self-judgment excluded` };
    }
    return r;
  });
}

export function aggregateJury(results: BinaryJudgeResult[]): BinaryJudgeResult {
  const valid = results.filter(r => !r.error && r.criteria.length > 0);
  if (valid.length < 2) {
    // Non-statué: quorum is 2. Empty criteria — never an auto-rejection.
    return {
      criteria: [], passedCount: 0, total: 8, allPassed: false,
      costUsd: results.reduce((sum, r) => sum + (r.costUsd ?? 0), 0),
      judgeFamily: valid.map(r => r.judgeFamily ?? '?').join('+') || undefined,
      judgeProvider: `jury(${valid.length}/${results.length})`,
      error: `jury_unavailable: ${valid.length} valid vote(s) — quorum is 2, verdict retriable`,
    };
  }
  const ids = Object.keys(CRITERIA_LABELS);
  const criteria: CriteriaJudgment[] = ids.map(id => {
    const votes = valid.map(r => r.criteria.find(c => c.id === id)).filter((c): c is CriteriaJudgment => !!c);
    const yes = votes.filter(v => v.passed).length;
    const passed = votes.length >= 2 && (votes.length === 2 ? yes === 2 : yes * 2 > votes.length);
    const dissent = votes.find(v => v.passed !== passed) ?? votes[0];
    const sufficiency = votes.length === 0 ? 'no genuine verdict — judges unavailable on this criterion'
      : votes.length === 1 ? 'single genuine verdict — criterion quorum is 2, unverifiable this round' : '';
    return {
      id,
      label: CRITERIA_LABELS[id],
      passed,
      reason: `${yes}/${votes.length} judges pass${sufficiency ? ` — ${sufficiency}` : ''}${dissent && !sufficiency ? ` — ${dissent.reason}` : ''}`.slice(0, 300),
    };
  });
  // Erosion guard: a criterion needs 2 genuine votes to statue. If fewer than
  // half the criteria even REACH that quorum, the jury could not examine the
  // note — verdict unavailable and retriable, never a fake rejection (v11:
  // 429-storm window would otherwise have executed an unexamined note).
  const statuable = criteria.filter((c, i) => {
    const id = ids[i];
    const votes = valid.map(r => r.criteria.find(cc => cc.id === id)).filter(cc => !!cc);
    return votes.length >= 2;
  }).length;
  if (statuable < ids.length / 2) {
    return {
      criteria: [], passedCount: 0, total: ids.length, allPassed: false,
      costUsd: results.reduce((sum, r) => sum + (r.costUsd ?? 0), 0),
      judgeFamily: valid.map(r => r.judgeFamily ?? '?').join('+') || undefined,
      judgeProvider: `jury(${valid.length}/${results.length})`,
      error: `jury_unavailable: only ${statuable}/${ids.length} criteria reached vote quorum — verdict retriable`,
    };
  }
  const passedCount = criteria.filter(c => c.passed).length;
  return {
    criteria,
    passedCount,
    total: criteria.length,
    allPassed: passedCount === criteria.length,
    costUsd: results.reduce((sum, r) => sum + (r.costUsd ?? 0), 0),
    judgeFamily: valid.map(r => r.judgeFamily ?? '?').join('+') || undefined,
    judgeProvider: `jury(${valid.length}/${results.length})`,
    error: valid.length < 2 ? `jury_unavailable: ${valid.length} valid vote(s) — quorum is 2, verdict retriable` : undefined,
  };
}

export async function judgeBinaryCriteriaJury(
  input: Parameters<typeof judgeBinaryCriteria>[0] & { size?: number; pool?: LLMProvider[]; seats?: JurySeat[] },
): Promise<BinaryJudgeResult & { members: BinaryJudgeResult[] }> {
  // Seat-spec path (default, user directive 2026-12-15): pinned model families.
  // Legacy provider-pool path kept for tests/calibration overrides.
  if (!input.pool) {
    const selection = selectJurySeats(input.producerFamily, input.size ?? 4, input.seats ?? DEFAULT_JURY_SEATS);
    const seats = selection.seats;
    console.log(`[JURY] seating: ${seats.map(s => s.label).join('+') || '(none available)'} — ${selection.substitutions.join('; ') || 'no substitutions'}`);
    if (seats.length === 0) {
      return {
        criteria: [], passedCount: 0, total: 8, allPassed: false, costUsd: 0,
        error: 'jury_unavailable: no juror family available — verdict retriable',
        members: [],
      };
    }
    const runSeat = (seat: JurySeat, useFallback: boolean) => judgeBinaryCriteria({
      ...input,
      provider: seat.provider,
      ...(useFallback && seat.fallbackEndpoint ? { forceEndpoint: seat.fallbackEndpoint } : seat.forceEndpoint ? { forceEndpoint: seat.forceEndpoint } : {}),
      ...(useFallback && seat.fallbackModel ? { forceModel: seat.fallbackModel } : seat.forceModel ? { forceModel: seat.forceModel } : {}),
      ...(seat.disableThinking ? { disableThinking: seat.disableThinking } : {}),
    }).then(r => r ?? {
      criteria: [], passedCount: 0, total: 8, allPassed: false, costUsd: 0, error: 'no result',
    } as BinaryJudgeResult);
    const settleSeats = (ss: JurySeat[]) => Promise.all(ss.map(async seat => {
      const primary = await runSeat(seat, false);
      // endpoint failover: a seat whose every criterion errored on the
      // primary endpoint retries once on the fallback host before being
      // declared dead — quota deaths (429 free-models-per-day) must not
      // silently amputate the jury mid-run.
      if (seat.fallbackEndpoint && primary.criteria.length === 0) {
        const retried = await runSeat(seat, true);
        if (retried.criteria.length > 0) return { ...retried, judgeProvider: (retried.judgeProvider ?? seat.label) + '+fallback' };
      }
      return primary;
    }));
    const settled = await settleSeats(seats);
    let members = dedupeJurors(enforceJuryIndependence(settled, input.producerFamily));
    const firstValid = members.filter(r => !r.error && r.criteria.length > 0).length;
    if (firstValid < 2) {
      const retrySettled = await settleSeats(seats);
      const retried = dedupeJurors(enforceJuryIndependence(retrySettled, input.producerFamily));
      const validOf = (rs: BinaryJudgeResult[]) => rs.filter(r => !r.error && r.criteria.length > 0).length;
      if (validOf(retried) >= validOf(members)) members = retried;
    }
    return { ...aggregateJury(members), members };
  }

  const selection = selectJuryMembers(input.producerFamily, input.size ?? 3, input.pool);
  const providers = selection.members;
  if (selection.substitutions.length > 0) {
    console.log(`[JURY] seating: ${providers.join('+') || '(none available)'} — ${selection.substitutions.join('; ')}`);
  }
  if (providers.length === 0) {
    return {
      criteria: [], passedCount: 0, total: 8, allPassed: false, costUsd: 0,
      error: 'jury_unavailable: no juror family available — verdict retriable',
      members: [],
    };
  }
  const settled = await Promise.all(providers.map(provider =>
    judgeBinaryCriteria({ ...input, provider }).then(r => r ?? {
      criteria: [], passedCount: 0, total: 8, allPassed: false, costUsd: 0, error: 'no result',
    } as BinaryJudgeResult),
  ));
  let members = dedupeJurors(enforceJuryIndependence(settled, input.producerFamily));
  // Quorum self-heal: a jury that cannot reach two valid votes must not
  // deliver a verdict — votes.length >= 2 in the aggregation means a degraded
  // jury auto-fails all 8 criteria regardless of the artifact (live evidence:
  // trust-81 note executed 0/8 by a 1/3 jury after anthropic JSON-truncation
  // + freepool empty). Retry failed jurors once before accepting degradation —
  // a real jury adjourns and reconvenes, it does not convict without quorum.
  const firstValid = members.filter(r => !r.error && r.criteria.length > 0).length;
  if (firstValid < 2) {
    const retrySettled = await Promise.all(providers.map((provider, i) => {
      const cur = members[i];
      if (cur && !cur.error && cur.criteria.length > 0) return Promise.resolve(cur);
      return judgeBinaryCriteria({ ...input, provider }).then(r => r ?? cur);
    }));
    const retried = dedupeJurors(enforceJuryIndependence(retrySettled, input.producerFamily));
    // Keep the attempt with more valid votes; ties keep the first.
    const validOf = (rs: BinaryJudgeResult[]) => rs.filter(r => !r.error && r.criteria.length > 0).length;
    if (validOf(retried) >= validOf(members)) members = retried;
  }
  return { ...aggregateJury(members), members };
}

/** Jury preflight (user directive 2026-12-23): count the freepool calls a
 *  jury run requires and probe every seat BEFORE the pipeline spends — a
 *  quota-dead seat discovered mid-run has already burned the run's budget
 *  on an artifact the jury cannot examine.
 *
 *  Arithmetic: 8 criteria × 1 call each per seat = 8 calls per seat, all
 *  parallel. With 3 seats that is 24 freepool-endpoint calls worst case,
 *  +8 per endpoint-failover retry. The probe is 1 call per seat (3 total).
 *  A run should not launch when fewer than 2 independent families answer. */
export async function preflightJuryAvailability(
  seats: JurySeat[] = DEFAULT_JURY_SEATS,
): Promise<{
  seats: Array<{ label: string; family: string; ok: boolean; latencyMs: number; error?: string; usedFallback?: boolean }>;
  independentFamilies: number;
  requiredCallsPerRun: number;
  probeCallsSpent: number;
  launchable: boolean;
}> {
  const { callLLM } = await import('../llm/unified-llm');
  const probe = async (seat: JurySeat, useFallback: boolean) => {
    const t0 = Date.now();
    try {
      const r = await callLLM({
        task: 'fact_check', temperature: 0, maxTokens: 2000, maxCostUsd: 0.02, timeoutMs: 240_000,
        provider: seat.provider,
        ...(useFallback && seat.fallbackEndpoint ? { forceEndpoint: seat.fallbackEndpoint } : seat.forceEndpoint ? { forceEndpoint: seat.forceEndpoint } : {}),
        ...(useFallback && seat.fallbackModel ? { forceModel: seat.fallbackModel } : seat.forceModel ? { forceModel: seat.forceModel } : {}),
        ...(seat.disableThinking ? { disableThinking: seat.disableThinking } : {}),
        messages: [
          { role: 'system', content: 'Answer with the single word YES.' },
          { role: 'user', content: 'ping' },
        ],
      });
      return { label: seat.label, family: seatFamily(seat), ok: (r.content ?? '').trim().length > 0, latencyMs: Date.now() - t0, usedFallback: useFallback };
    } catch (e) {
      return { label: seat.label, family: seatFamily(seat), ok: false, latencyMs: Date.now() - t0, error: String((e as Error)?.message ?? e).slice(0, 160), usedFallback: useFallback };
    }
  };
  // Serial probes: parallel probing raced on the nvidia host — concurrent
  // probes made the nemotron fallback fail while the qwen probe held the
  // endpoint (measured 2026-12-23: solo fallback probe OK in 22s, concurrent
  // fails). Preflight runs once per run — the serial minute is cheap insurance.
  const results: Array<{ label: string; family: string; ok: boolean; latencyMs: number; error?: string; usedFallback?: boolean }> = [];
  for (const seat of seats) {
    const primary = await probe(seat, false);
    if (!primary.ok && seat.fallbackEndpoint) {
      const fb = await probe(seat, true);
      if (fb.ok) { results.push(fb); continue; }
    }
    results.push(primary);
  }
  const okFamilies = new Set(results.filter(r => r.ok).map(r => r.family));
  return {
    seats: results,
    independentFamilies: okFamilies.size,
    requiredCallsPerRun: 8 * seats.length,
    probeCallsSpent: results.length,
    launchable: okFamilies.size >= 2,
  };
}
