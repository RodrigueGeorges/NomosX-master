/**
 * Unified LLM Service — Phase 0 re-cabled (01/07/2026)
 *
 * Six providers (DeepSeek, GLM-5.3/z.ai, OpenAI, Anthropic, Kimi K3/Moonshot, Google):
 * - Task→model assignment table (single source of truth, see TASK_ASSIGNMENT)
 * - Cross-family fallback: Kimi K3 ↔ GPT-6-Astra flagship pair, DeepSeek/GLM/Google fallback
 * - Per-provider configurable timeouts (GLM needs ≥120s for 30-90s first-token latency)
 * - Opposite-family rule for fact_check / citation_verification (anti blind-spot)
 * - Circuit breaker per provider (2 tiers: 60s cooldown, 24h auto-suspend)
 * - Kimi K3: temperature=1 enforced, reasoning_effort low/high per task class
 * - Anthropic Opus 5 / Sonnet 5: temperature parameter omitted (API requirement)
 *
 * Flagship orchestration (2026-08): Kimi K3 = analytical brain (strategic_analyst,
 * analyst_brief, elenchus, harvard_council, stress_test, primary_data_synthesis,
 * auto_revision). GPT-6-Astra = pen & judge (editorial_arbiter, meta_analysis,
 * structural_editor, fact_check, citation_verification). DeepSeek Flash =
 * fast utility + bulk reading. GLM-5.3 = extraction/translation + fallback.
 * Pre-suspension configurable via LLM_PRE_SUSPENDED env (default: anthropic).
 */

import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import crypto from 'crypto';
import { assertExecutionActive, getExecutionSignal, withExecutionDeadline } from '../worker/execution-scope';
import { isFreeRun } from '../free-run';
import { env } from '../env';
import { getCachedLLMResponse,cacheLLMResponse } from '../cache/redis-cache';
import Sentry from '@sentry/nextjs';
import { traceLLMCall, traceLLMGeneration } from '../agent/langfuse';
import { getTraceContext } from '../agent/trace-context';
import { filterByCapability, type LLMCapability } from '../agent/radar-innovations';
import { getLlmCassetteMode, isCassetteLiveTask, recordLlmCassette, replayLlmCassette } from './cassette';
import { installIoCassette } from './io-cassette';

// The IO cassette intercepts fetch for the whole process in record/replay —
// embeddings, reranker, MiniCheck, source APIs. No-op in live mode.
installIoCassette();

// ============================================================================
// FAMILY & PROVIDER TYPES
// ============================================================================

/**
 * LLMFamily groups providers into two "camps" for cross-family fallback and the
 * opposite-family verification rule. Today family === provider 1:1, but this
 * indirection is intentional: it lets us later group e.g. multiple GLM-compatible
 * providers under one family without touching call sites.
 */
export type LLMFamily = "deepseek" | "glm" | "openai" | "anthropic" | "kimi" | "google" | "freepool";
export type LLMProvider = "deepseek" | "glm" | "openai" | "anthropic" | "kimi" | "google" | "freepool";

export type LLMTask =
  // Fast / cheap / frequent — DeepSeek-flash
  | "query_enhancement"
  | "topic_classification"
  | "casting"
  | "editor_in_chief"
  | "swarm_persona"
  // Extraction / verification — opposite-family rule applies at runtime
  | "fact_check"
  | "citation_verification"
  // Heavy context, cache-friendly — GLM-5.2
  | "reader_v3"
  | "strategic_analyst"
  | "harvard_council"
  | "elenchus"
  // Heavy output, cheap tokens — DeepSeek-v4-pro
  | "analyst_brief"
  | "meta_analysis"
  | "editorial_arbiter"
  | "auto_revision"
  // Conversational, routed by depth at call site
  | "studiox"
  // Adaptive enrichment — fast reasoning about evidence sufficiency
  | "enrichment_reasoner"
  // Preflight checks — semantic alignment + query reformulation
  | "preflight_semantic_check"
  | "query_reformulation"
  | "question_verify"
  | "question_generate"
  // Structural review — narrative arc validation (Pyramid Principle, SCR)
  | "structural_editor"
  // Primary data synthesis — expert interviews, surveys, datasets
  | "primary_data_synthesis"
  // Policy stress test — multi-archetype risk review
  | "stress_test"
  // Final judge — plan §3.3: Sonnet 5.5, once per publication candidate
  | "final_judge"
  // Legacy task names — kept for backward compat during migration, mapped in LEGACY_TASK_ALIAS
  | "classification"
  | "extraction"
  | "citation"
  | "analysis"
  | "strategic_analysis"
  | "critique"
  | "rewrite"
  | "reflection"
  // V3.2: New tasks for 2026 innovations
  | "verbal_rerank"
  | "reflective_rag"
  | "cite_audit"
  // Sprint 17: Delphi foresight — multi-expert scenario calibration
  | "delphi_round1"
  | "delphi_round2"
  | "cross_impact"
  | "translation";

/** Maps deprecated task names (pre-Phase-0) onto the new task vocabulary. */
const LEGACY_TASK_ALIAS: Partial<Record<LLMTask, LLMTask>> = {
  classification: "topic_classification",
  extraction: "reader_v3",
  citation: "citation_verification",
  analysis: "analyst_brief",
  strategic_analysis: "strategic_analyst",
  critique: "elenchus",
  rewrite: "auto_revision",
};

function normalizeTask(task: LLMTask | undefined): LLMTask {
  if (!task) return "studiox";
  return LEGACY_TASK_ALIAS[task] ?? task;
}

export const PROVIDER_FAMILY: Record<LLMProvider, LLMFamily> = {
  deepseek: "deepseek",
  glm: "glm",
  openai: "openai",
  anthropic: "anthropic",
  kimi: "kimi",
  google: "google",
  freepool: "freepool",
};

const FAMILY_PROVIDER: Record<LLMFamily, LLMProvider> = {
  deepseek: "deepseek",
  glm: "glm",
  openai: "openai",
  anthropic: "anthropic",
  kimi: "kimi",
  google: "google",
  freepool: "freepool",
};

/**
 * Cross-family fallback order. Primary pair is DeepSeek ↔ Kimi (the two workhorse
 * families); GLM/OpenAI/Anthropic are fallback so a single vendor outage never
 * stops publication.
 */
// "freepool" is appended LAST in every chain: the free-tier safety net only
// engages once every paid provider is suspended or exhausted.
const CROSS_FAMILY_FALLBACK: Record<LLMFamily, LLMFamily[]> = {
  // v13 regime (directive 2026-12-19): deepseek removed from every chain —
  // the key is revoked. Kimi stays filtered out at chain-build time for any
  // task != final_judge (diet regime), so its presence here is inert.
  deepseek: ["glm", "freepool"],
  glm: ["freepool", "google"], // diet regime: free tier first; never deepseek, never anthropic-openai (pre-suspended)
  openai: ["glm", "freepool"],
  anthropic: ["glm", "freepool"],
  kimi: ["glm", "freepool"],
  google: ["glm", "freepool"],
  freepool: ["glm"],
};

/** Opposite family for the fact_check / citation_verification independence rule. */
// While only Kimi + GLM are funded, they audit each other — that preserves the
// cross-family independence invariant. Restore kimi↔openai pairing when the
// OpenAI account is topped up.
// Verifier preferred = google (Gemini 3.8 Flash — best groundedness/$). When
// Google has no key the rule falls through to TASK_ASSIGNMENT and the cross-
// family chain still lands on a different family than the producer — except
// kimi→glm, which must stay GLM-first so kimi-produced text never verifies
// itself when the chain's first live provider is kimi.
const OPPOSITE_FAMILY: Record<LLMFamily, LLMFamily> = {
  // v13 regime (directive 2026-12-19): deepseek revoked, kimi reserved for
  // final_judge only — neither may appear in a verification chain. GLM is
  // now the producer family, so glm-produced text verifies on google
  // (Gemini flash tier — different family, live key). Non-glm production
  // verifies on glm, the funded writer-family.
  deepseek: "glm",
  glm: "google",
  openai: "glm",
  anthropic: "glm",
  kimi: "glm",
  google: "glm",
  freepool: "glm",
};

// ============================================================================
// TASK → MODEL ASSIGNMENT — SINGLE SOURCE OF TRUTH
// ============================================================================

interface TaskAssignment {
  provider: LLMProvider;
  model: string;
  /** Per-task, per-provider timeout override. Falls back to PROVIDER_DEFAULT_TIMEOUT_MS. */
  timeoutMs: number;
}

/**
 * Configurable per-provider default timeout (ms). GLM-5.2 has 30-90s first-token
 * latency on large contexts — its floor is enforced in getCallTimeout() below.
 * These are NOT hardcoded inline at call sites; adjust here as real latency data
 * comes in from the golden-set validation (Étape 5).
 */
const PROVIDER_DEFAULT_TIMEOUT_MS: Record<LLMProvider, number> = {
  deepseek: 60_000,
  glm: 180_000,
  openai: 60_000,
  anthropic: 90_000,
  kimi: 300_000,
  google: 120_000,
  // Freepool tries several free-tier endpoints inside one call — reasoning
  // models on OpenRouter routinely need >90s, so the cascade window has to
  // outlast a slow endpoint instead of aborting it at the boundary.
  freepool: 240_000,
};

/** Hard floor per provider — never go below this even if a task requests less. */
const PROVIDER_MIN_TIMEOUT_MS: Record<LLMProvider, number> = {
  deepseek: 30_000,
  glm: 180_000,
  openai: 30_000,
  anthropic: 30_000,
  kimi: 120_000,
  google: 30_000,
  freepool: 30_000,
};

/** Resolved once at module load — KIMI_MODEL env override (default kimi-k3.1-pro,
 *  verified live against api.moonshot.ai/v1/models 2026-11-27). */
const KIMI_MODEL = env.KIMI_MODEL || "kimi-k3.1-pro";

/** Fast/cheap utility model — glm-4.5-air ($0.20/$1.10 per Mtok, ~15× cheaper
 *  than the kimi-k3 fallback it replaces while OpenAI is out of credits). */
const GLM_FAST = "glm-4.5-air";
/** Claude §2 verified IDs (api /models, 2026-11-27): glm-5.3 is the newest
 *  flagship the z.ai account can access (glm-5.4 → 403 permission), same
 *  $1.4/$4.4 pricing as 5.2 with a 1M context — strict upgrade. */
const GLM_WRITER = env.GLM_MODEL || "glm-5.3";
/** Plan §3.2: glm-5.3 burns its output budget on thinking inside jsonMode
 *  and returns finish=length with empty JSON (measured twice, canary-4).
 *  glm-5.2 does not always-think (glmAlwaysThinks matches 5.3+ only), so
 *  structured-JSON tasks pin to it — thinking stays disableable. */
const GLM_JSON = env.GLM_JSON_MODEL || "glm-5.2"; // measured canary-4: 5.3 burns output on thinking inside jsonMode — do NOT upgrade this default
const KIMI_PRO = "kimi-k3.1-pro";
const DEEPSEEK_PRO = env.DEEPSEEK_MODEL_REASONING || "deepseek-v4-pro";

const TASK_ASSIGNMENT: Record<LLMTask, TaskAssignment> = {
  // Fast / cheap / frequent — glm-4.5-air (OpenAI credits exhausted 2026-09,
  // DeepSeek 402. GLM is the live budget workhorse; fallback chain → kimi.)
  query_enhancement:      { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  topic_classification:   { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  casting:                { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  // One call per cycle that picks the subjects and drafts the forecast
  // questions — judgement, not volume.
  // kimi-k3.1-pro primary: paired-window sim 2026-11-28 — glm-5.3 produced
  // valid selections only 2/6 (empty/truncated JSON, 12k-token thinking);
  // kimi 3/3 at $0.0275/call. glm stays the explicit retry + cascade member.
  editor_in_chief:        { provider: "glm", model: "glm-5.3-flash", timeoutMs: 60_000 }, // diet regime 2026-12-18: kimi reserved for final_judge only; glm-5.3-flash validated 97% parse on the mono-judge bench; nemotron-free via freepool fallback
  swarm_persona:          { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },

  // Extraction / verification — Claude §2: DeepSeek V4 Pro verifies text it
  // did not produce (OPPOSITE_FAMILY routes producer-family → deepseek).
  // Gemini 3.8 Flash remains the preferred verifier IF a Google key is
  // funded — swap provider back to "google" then.
  fact_check:             { provider: "google", model: "gemini-3.8-flash", timeoutMs: 60_000 }, // anthropic preferred when credits return
  citation_verification:  { provider: "google", model: "gemini-3.8-flash", timeoutMs: 60_000 }, // anthropic preferred when credits return

  // Heavy INPUT + OUTPUT — Claude §2 "Rédaction": GLM-5.2 writes; the
  // cross-family chain falls back to Kimi K3.1 Pro while OpenAI/others
  // are suspended. reader_v3 stays on the volume tier (glm-4.5-air).
  reader_v3:              { provider: "glm", model: GLM_FAST, timeoutMs: 300_000 },
  strategic_analyst:      { provider: "glm", model: GLM_WRITER, timeoutMs: 180_000 }, // v13 regime: glm-5.3 paid z.ai, pinned, NO fallback (PRODUCER_PINNED)
  harvard_council:        { provider: "google", model: "gemini-3.8-flash", timeoutMs: 180_000 }, // v13 post-mortem: was glm — the producer family in a council seat is self-judgment, forbidden by the run contract
  // Contre-analyse — plan §3.1 juge ≠ producteur: analyst_brief produit sur
  // Kimi K3.1 Pro, donc elenchus juge sur DeepSeek V4 Pro (autre famille).
  elenchus:               { provider: "google", model: "gemini-3.8-flash", timeoutMs: 600_000 }, // v13: glm is the producer — a judge never sits in the producer family

  // Heavy structured-JSON OUTPUT — GLM-5.2 (128K-class output headroom,
  // reasoning_effort=high on reasoning tasks).
  // glm-5.3 burns the full output budget on thinking inside jsonMode and
  // returns finish=length with empty JSON (measured twice, canary-4) —
  // kimi rescued both passes via fallback, so it is now the primary.
  // Analyst: glm-5.3 paid z.ai direct (v13 regime, directive 2026-12-19 —
  // deepseek revoked). Pinned, NO fallback: hard-stop as producer_unavailable
  // if glm dies — independence is a validation precondition. jsonMode passes
  // get reasoning_effort=low + the 12k output floor (glmAlwaysThinks branch).
  analyst_brief:          { provider: "glm", model: GLM_WRITER, timeoutMs: 180_000 },
  auto_revision:          { provider: "glm", model: GLM_JSON, timeoutMs: 600_000 },
  editorial_arbiter:      { provider: "glm", model: GLM_JSON, timeoutMs: 600_000 },

  // Precision / structure — GLM-5.2 writing tier.
  meta_analysis:          { provider: "glm", model: GLM_JSON, timeoutMs: 90_000 },
  structural_editor:      { provider: "glm", model: GLM_JSON, timeoutMs: 60_000 },

  // Conversational / utility — GLM fast tier
  studiox:                { provider: "glm", model: GLM_FAST, timeoutMs: 60_000 },
  enrichment_reasoner:    { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  preflight_semantic_check: { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  query_reformulation:    { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  // Question-gate — the funnel's publish-rate bottleneck: epistemic judgment
  // (resolvability, ambiguity) requires a strong verifier, not a fast-tier
  // model. Generation on glm-5.3, independent verification on kimi (cross-
  // family vs the generator) — measured false-reject fix, not looser standards.
  question_generate:      { provider: "glm", model: GLM_JSON, timeoutMs: 60_000 },
  question_verify:        { provider: "freepool", model: "nvidia/nemotron-3-ultra-550b-a55b:free", timeoutMs: 60_000 }, // diet regime: kimi reserved for final_judge only

  // Primary data synthesis — GLM-5.2 writing tier.
  primary_data_synthesis: { provider: "glm", model: GLM_JSON, timeoutMs: 600_000 },
  // Policy stress test — contre-analyse: DeepSeek V4 Pro (plan §3.1,
  // family ≠ producer Kimi).
  stress_test: { provider: "google", model: "gemini-3.8-flash", timeoutMs: 600_000 }, // v13: off the producer family — never self-judged
  // Final judge — plan §3.3: Claude Sonnet 5.5, once per publication
  // candidate at the publication control.
  final_judge: { provider: "kimi", model: KIMI_PRO, timeoutMs: 300_000 }, // explicit config (user directive 2026-12-15): Kimi K3.1 Pro — NOT a fallback; anthropic never preferred

  // Legacy aliases — never read directly (normalizeTask() redirects before lookup),
  // kept so LLMTask stays a superset and TS doesn't complain about missing keys.
  classification:         { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  extraction:             { provider: "glm", model: GLM_FAST, timeoutMs: 120_000 },
  citation:               { provider: "glm", model: GLM_FAST, timeoutMs: 60_000 },
  analysis:               { provider: "glm", model: GLM_FAST, timeoutMs: 120_000 },
  strategic_analysis:     { provider: "glm", model: GLM_JSON, timeoutMs: 600_000 },
  critique:               { provider: "google", model: "gemini-3.8-flash", timeoutMs: 120_000 }, // anthropic opus preferred when credits return
  rewrite:                { provider: "glm", model: GLM_FAST, timeoutMs: 120_000 },
  reflection:             { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  // V3.2: New tasks for 2026 innovations
  verbal_rerank:          { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  reflective_rag:         { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  cite_audit:             { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  // Sprint 17: Delphi foresight — fast reasoning for multi-expert elicitation
  delphi_round1:          { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  delphi_round2:          { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  cross_impact:           { provider: "glm", model: GLM_FAST, timeoutMs: 30_000 },
  translation:            { provider: "glm", model: GLM_FAST, timeoutMs: 120_000 },
};

/**
 * Tasks that benefit from extended reasoning (thinking / high reasoning_effort).
 * Single source of truth — previously duplicated in 4 call sites with drifting contents.
 */
const REASONING_TASKS: Set<LLMTask> = new Set([
  "elenchus", "reader_v3", "strategic_analyst", "analyst_brief", "auto_revision",
  "editorial_arbiter", "harvard_council", "critique", "extraction", "strategic_analysis",
]);

/** Fast tasks — used to pick fast vs. reasoning model on FALLBACK providers. */
const FAST_TASKS: Set<LLMTask> = new Set([
  "query_enhancement", "topic_classification", "casting", "editor_in_chief",
  "swarm_persona", "fact_check", "citation_verification", "classification", "citation",
  "enrichment_reasoner", "meta_analysis", "structural_editor",
]);

// ============================================================================
// MODEL CONFIGURATIONS (cost per 1K tokens)
// ============================================================================
const MODEL_CONFIG: Record<string, Record<string, {
  contextWindow: number;
  costPer1kInput: number;
  costPer1kOutput: number;
  /** GLM/z.ai prefix-cache hit rate — much cheaper than regular input */
  costPer1kCachedInput?: number;
}>> = {
  deepseek: {
    // Claude §2 cost table (per 1K tokens = $/Mtok ÷ 1000): V4 Pro peaks at
    // $1.32/$3.96 — conservative peak pricing; off-peak is half. V4 Flash
    // $0.44/$1.32 peak. deepseek-flash alias kept for legacy callers.
    "deepseek-v4-pro": { contextWindow: 1048576, costPer1kInput: 0.00132, costPer1kOutput: 0.00396 },
    "deepseek-v4-flash": { contextWindow: 1048576, costPer1kInput: 0.00044, costPer1kOutput: 0.00132 },
    "deepseek-flash": { contextWindow: 1048576, costPer1kInput: 0.00044, costPer1kOutput: 0.00132 },
    "deepseek-chat": { contextWindow: 128000, costPer1kInput: 0.00028, costPer1kOutput: 0.00042 },
    "deepseek-reasoner": { contextWindow: 128000, costPer1kInput: 0.00028, costPer1kOutput: 0.00042 },
  },
  glm: {
    // z.ai GLM family — glm-5.3 verified live on /models + chat 2026-11-27
    // ($1.4/$4.4 per Mtok, cached $0.26 — same price as 5.2, newer weights).
    // glm-5.3-flash ($0.15/$0.50) is the cheap volume-tier candidate pending
    // an A/B against glm-4.5-air; glm-5.4 exists but this account lacks access.
    "glm-5.3": {
      contextWindow: 200000,
      costPer1kInput: 0.0014,
      costPer1kOutput: 0.0044,
      costPer1kCachedInput: 0.00026,
    },
    "glm-5.3-flash": {
      contextWindow: 200000,
      costPer1kInput: 0.00015,
      costPer1kOutput: 0.0005,
      costPer1kCachedInput: 0.00003,
    },
    "glm-5.2": {
      contextWindow: 200000,
      costPer1kInput: 0.0014,
      costPer1kOutput: 0.0044,
    },
    "glm-4.6": {
      contextWindow: 200000,
      costPer1kInput: 0.0006,
      costPer1kOutput: 0.0022,
    },
    "glm-4.5": {
      contextWindow: 128000,
      costPer1kInput: 0.0006,
      costPer1kOutput: 0.0022,
    },
    "glm-4.5-air": {
      contextWindow: 128000,
      costPer1kInput: 0.0002,
      costPer1kOutput: 0.0011,
    },
    "glm-4.5-flash": {
      contextWindow: 128000,
      costPer1kInput: 0.0,
      costPer1kOutput: 0.0,
    },
  },
  openai: {
    "gpt-4o": { contextWindow: 128000, costPer1kInput: 0.005, costPer1kOutput: 0.015 },
    "gpt-4o-mini": { contextWindow: 128000, costPer1kInput: 0.00015, costPer1kOutput: 0.0006 },
    "gpt-4-turbo": { contextWindow: 128000, costPer1kInput: 0.01, costPer1kOutput: 0.03 },
    "gpt-5.6-luna": { contextWindow: 256000, costPer1kInput: 0.0003, costPer1kOutput: 0.0015 },
    "gpt-6-luna": { contextWindow: 1100000, costPer1kInput: 0.0001, costPer1kOutput: 0.0005 },
    "gpt-6-sol": { contextWindow: 872000, costPer1kInput: 0.002, costPer1kOutput: 0.01, costPer1kCachedInput: 0.0002 },
    "gpt-6-astra": { contextWindow: 1000000, costPer1kInput: 0.01, costPer1kOutput: 0.05 },
  },
  google: {
    "gemini-3.8-flash": { contextWindow: 1000000, costPer1kInput: 0.00075, costPer1kOutput: 0.00375 },
    "gemini-3-flash-preview": { contextWindow: 1000000, costPer1kInput: 0.0005, costPer1kOutput: 0.003, costPer1kCachedInput: 0.00005 },
    "gemini-3.1-flash-lite": { contextWindow: 1000000, costPer1kInput: 0.00025, costPer1kOutput: 0.0015, costPer1kCachedInput: 0.000025 },
    "gemini-3.5-flash-lite": { contextWindow: 1000000, costPer1kInput: 0.0003, costPer1kOutput: 0.0025 },
  },
  anthropic: {
    // Claude §2: Sonnet 5.5 = $2/$10 per Mtok (cache read $0.10–0.20,
    // batch −50%). ID unverified until the Anthropic account is funded —
    // TASK_ASSIGNMENT does not route here yet.
    "claude-sonnet-5-5": { contextWindow: 1000000, costPer1kInput: 0.002, costPer1kOutput: 0.010, costPer1kCachedInput: 0.00015 },
    "claude-sonnet-5": { contextWindow: 1000000, costPer1kInput: 0.002, costPer1kOutput: 0.010, costPer1kCachedInput: 0.0002 },
    "claude-opus-5-5": { contextWindow: 1000000, costPer1kInput: 0.004, costPer1kOutput: 0.02, costPer1kCachedInput: 0.0002 },
    "claude-opus-5": { contextWindow: 1000000, costPer1kInput: 0.005, costPer1kOutput: 0.025 },
  },
  kimi: {
    // Claude §2: Kimi K3.1 Pro = $2/$10 per Mtok, cache $0.20/Mtok —
    // verified live on api.moonshot.ai/v1/models 2026-11-27.
    "kimi-k3.1-pro": {
      contextWindow: 1048576,
      costPer1kInput: 0.002,
      costPer1kOutput: 0.010,
      costPer1kCachedInput: 0.0002,
    },
    "kimi-k3": {
      contextWindow: 1048576,
      costPer1kInput: 0.003,
      costPer1kOutput: 0.015,
      costPer1kCachedInput: 0.0003,
    },
  },
};

// Retry configuration
const RETRY_CONFIG = {
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
  retryableStatusCodes: [429, 500, 502, 503, 504],
};

function isRetryableError(error: any): boolean {
  if (!error) return false;
  // Terminal errors are never retryable
  if (isTerminalError(error)) return false;
  const status = error.status || error.statusCode || error?.response?.status;
  if (RETRY_CONFIG.retryableStatusCodes.includes(status)) return true;
  const msg = (error.message || "").toLowerCase();
  // 400 with "balance"/"quota"/"limit"/"suspended" → provider is unusable, trigger cross-family fallback
  if (status === 400 && (msg.includes("balance") || msg.includes("quota") || msg.includes("suspended") || msg.includes("credit") || msg.includes("billing") || msg.includes("plan"))) {
    return true; // Will trigger fallback rather than retry same provider
  }
  return msg.includes("rate limit") || msg.includes("timeout") || msg.includes("overloaded") || msg.includes("capacity");
}

function getRetryDelay(attempt: number): number {
  const delay = Math.min(
    RETRY_CONFIG.baseDelayMs * Math.pow(2, attempt),
    RETRY_CONFIG.maxDelayMs
  );
  // Add jitter (±25%)
  return delay * (0.75 + Math.random() * 0.5);
}

// ── GLM debit control (v13 regime, directive 2026-12-19): glm is now the
// pinned producer — a 429 storm kills the run as producer_unavailable, so
// prevention is a hard requirement: cap concurrency and space call starts.
// A PERSISTENT 429 still surfaces through withRetry → chain exhausted →
// ProducerUnavailableError (pinned tasks never fall back, by design).
const GLM_MAX_CONCURRENT = Math.max(1, Number(process.env.NOMOSX_GLM_MAX_CONCURRENT ?? 3)); // v13 post-mortem: effort-low calls measure 1.7-2.3s — concurrency 2 was the throughput ceiling (editor_in_chief 330 calls serialized into the dominant wall-time cost)
const GLM_MIN_SPACING_MS = Math.max(0, Number(process.env.NOMOSX_GLM_MIN_SPACING_MS ?? 400));
let glmInFlight = 0;
let glmGateChain: Promise<unknown> = Promise.resolve();
let glmLastStartMs = 0;

async function glmRateGate<T>(fn: () => Promise<T>): Promise<T> {
  const admit = glmGateChain.then(async () => {
    while (glmInFlight >= GLM_MAX_CONCURRENT) {
      await new Promise(r => setTimeout(r, 150));
    }
    const wait = glmLastStartMs + GLM_MIN_SPACING_MS - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    glmInFlight++;
    glmLastStartMs = Date.now();
  });
  glmGateChain = admit.catch(() => {});
  await admit;
  try { return await fn(); } finally { glmInFlight--; }
}

async function withRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= RETRY_CONFIG.maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error: any) {
      lastError = error;
      // Terminal errors (suspended accounts, auth failures) won't resolve on retry
      if (isTerminalError(error)) {
        throw error;
      }
      if (attempt < RETRY_CONFIG.maxRetries && isRetryableError(error)) {
        let delay = getRetryDelay(attempt);
        // 429s are window-shaped (per-minute quota): retrying inside the same
        // window just re-hits the cap (measured in jury calibration: NIM free
        // 429-storms at 1-8s backoff). Space retries across window boundaries.
        const st = error.status || error.statusCode || error?.response?.status;
        if (st === 429 || /rate limit/i.test(error.message ?? '')) {
          delay = Math.max(delay, 20_000 * (attempt + 1));
        }
        console.warn(`⚠️ ${label} attempt ${attempt + 1} failed (${error.status || error.message}), retrying in ${Math.round(delay)}ms...`);
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

// Circuit breaker: Redis-backed with in-memory fallback for serverless resilience
// P0-C: Two-tier circuit breaker (VeriSwarm/Cortex pattern 2026)
//   Tier 1: 3 failures → 60s cooldown (transient issues)
//   Tier 2: 5 failures → 24h auto-suspend (dead provider: low balance, suspended account)
const CIRCUIT_BREAKER_THRESHOLD = 3;      // failures before opening circuit (tier 1)
const CIRCUIT_BREAKER_SUSPEND_THRESHOLD = 5; // failures before auto-suspend (tier 2)
const CIRCUIT_BREAKER_RESET_MS = 60000;   // 1 min cooldown (tier 1)
const CIRCUIT_BREAKER_SUSPEND_MS = 86400000; // 24h suspension (tier 2)
const CB_REDIS_TTL = 120;                 // Redis TTL in seconds (2x reset window)
const CB_SUSPEND_TTL = 86400;             // 24h TTL for suspended providers
// v2: namespace bump flushes stale suspensions persisted by the old logic
// (e.g. a daily-quota 429 banning freepool for 24h — Redis TTL survives
// redeploys). Pre-suspended providers re-seed below on boot.
const CB_KEY = (p: string) => `nomosx:cb:llm:v2:${p}`;

interface CBState { failures: number; lastFailure: number; open: boolean; suspended?: boolean; suspendedUntil?: number }
const cbMemory: Record<string, CBState> = {}; // in-process fallback
const detStreakMemory: Record<string, number> = {};

// P2: Pre-suspend providers with known account issues (balance/credit exhausted)
// This prevents wasted calls and timeouts before the circuit breaker would naturally trip.
// Configurable via LLM_PRE_SUSPENDED (comma-separated). Defaults to accounts
// with confirmed dead credit or no key configured (anthropic — prod key
// returns 401 invalid x-api-key as of 2026-11-30; google — no usable key).
// DeepSeek was in this default and silently disabled every judge routed to
// it (elenchus/stress_test/fact_check): the account is funded, so it is
// live by default. Set LLM_PRE_SUSPENDED=google once the Anthropic key is
// replaced to re-enable the Sonnet final judge.
const SUSPENDED_PROVIDERS = new Set<string>(
  (process.env.LLM_PRE_SUSPENDED ?? 'anthropic,google')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean),
);
const SUSPENDED_UNTIL = Date.now() + CIRCUIT_BREAKER_SUSPEND_MS;
for (const p of SUSPENDED_PROVIDERS) {
  cbMemory[p] = { failures: CIRCUIT_BREAKER_SUSPEND_THRESHOLD, lastFailure: Date.now(), open: true, suspended: true, suspendedUntil: SUSPENDED_UNTIL };
}

async function getCBState(provider: string): Promise<CBState> {
  try {
    const { simpleRedisManager } = await import('../agent/redis-simple');
    if (simpleRedisManager.isRedisConnected()) {
      const remote = await simpleRedisManager.get<CBState>(CB_KEY(provider));
      if (remote) return remote;
    }
  } catch { /* Redis unavailable — use in-memory */ }
  return cbMemory[provider] ?? { failures: 0, lastFailure: 0, open: false };
}

async function setCBState(provider: string, state: CBState): Promise<void> {
  cbMemory[provider] = state;
  try {
    const { simpleRedisManager } = await import('../agent/redis-simple');
    if (simpleRedisManager.isRedisConnected()) {
      // A 24h suspension written with the 120s reset-window TTL evaporates
      // after 2min in Redis — the provider auto-"recovers" while still dead.
      await simpleRedisManager.setWithTTL(
        CB_KEY(provider), state, state.suspended ? CB_SUSPEND_TTL : CB_REDIS_TTL,
      );
    }
  } catch { /* Redis unavailable — in-memory only */ }
}

function isCircuitOpenSync(provider: string): boolean {
  const cb = cbMemory[provider];
  if (!cb) return false;
  // Check suspension (tier 2: 24h)
  if (cb.suspended && cb.suspendedUntil && Date.now() < cb.suspendedUntil) {
    return true; // Still suspended
  }
  if (cb.suspended && cb.suspendedUntil && Date.now() >= cb.suspendedUntil) {
    // Suspension expired — reset
    cbMemory[provider] = { failures: 0, lastFailure: 0, open: false };
    detStreakMemory[provider] = 0;
    return false;
  }
  // Check normal circuit (tier 1: 60s)
  if (!cb.open) return false;
  if (Date.now() - cb.lastFailure > CIRCUIT_BREAKER_RESET_MS) {
    cbMemory[provider] = { failures: 0, lastFailure: 0, open: false };
    detStreakMemory[provider] = 0;
    return false;
  }
  return true;
}

async function isCircuitOpen(provider: string): Promise<boolean> {
  const cb = await getCBState(provider);
  // Check suspension (tier 2: 24h)
  if (cb.suspended && cb.suspendedUntil && Date.now() < cb.suspendedUntil) {
    return true; // Still suspended
  }
  if (cb.suspended && cb.suspendedUntil && Date.now() >= cb.suspendedUntil) {
    // Suspension expired — reset
    await setCBState(provider, { failures: 0, lastFailure: 0, open: false });
    console.log(`🔌 Provider ${provider}: suspension expired — resuming`);
    return false;
  }
  // Check normal circuit (tier 1: 60s)
  if (!cb.open) return false;
  if (Date.now() - cb.lastFailure > CIRCUIT_BREAKER_RESET_MS) {
    await setCBState(provider, { failures: 0, lastFailure: 0, open: false });
    return false;
  }
  return true;
}

/**
 * P2-L: Check if a provider is currently suspended (24h auto-suspend).
 * Can be used by SCOUT to dynamically filter dead providers.
 */
export async function isProviderSuspended(provider: string): Promise<boolean> {
  const cb = await getCBState(provider);
  if (cb.suspended && cb.suspendedUntil && Date.now() < cb.suspendedUntil) {
    return true;
  }
  return false;
}

/**
 * P2-L: Get all currently suspended providers.
 * Used by SCOUT to dynamically filter dead providers from the rotation.
 */
export async function getSuspendedProviders(): Promise<string[]> {
  const suspended: string[] = [];
  for (const [provider, cb] of Object.entries(cbMemory)) {
    if (cb.suspended && cb.suspendedUntil && Date.now() < cb.suspendedUntil) {
      suspended.push(provider);
    }
  }
  return suspended;
}

async function recordProviderFailure(provider: string, error?: Error): Promise<void> {
  // Failure-Class Routing (2026): only systemic errors advance the circuit breaker.
  // - Deterministic errors (JSON parse, empty content): per-call issue, don't trip breaker.
  // - Systemic account errors (suspended, balance, auth): provider-wide outage, DO trip breaker.
  // - Transient errors (429, 500, timeout): advance breaker as before.
  if (error && isDeterministicError(error)) {
    // 2026 production-incident evidence (Compound AI reliability catalog):
    // most AI failures return 200 OK with degraded content. A single empty/
    // unparseable response is a per-call issue — but a CONSECUTIVE streak is
    // systemic semantic degradation: the provider is effectively dead while
    // answering (v8 evidence: freepool empty-contented every jury vote and was
    // never tripped, dooming the quorum). 3+ in a row counts as one systemic
    // failure; the streak resets on any success.
    detStreakMemory[provider] = (detStreakMemory[provider] ?? 0) + 1;
    if (detStreakMemory[provider] < 3) return;
    console.warn(`[LLM] ${provider}: ${detStreakMemory[provider]} consecutive degraded responses (empty/unparseable) — counting as systemic failure`);
  }
  // "all endpoints quota-cooled (+Nm)" is per-endpoint rate pacing, not
  // provider health — counting it as a failure used to escalate a 3-minute
  // TPM cool into a 24h provider ban within a single reader fan-out.
  if (error && /quota-cooled/i.test(error.message ?? "")) {
    return;
  }
  const cb = await getCBState(provider);
  const next: CBState = { failures: cb.failures + 1, lastFailure: Date.now(), open: cb.open, suspended: cb.suspended, suspendedUntil: cb.suspendedUntil };

  // Daily-quota 429s (e.g. Groq "tokens per day" free tier) are NOT dead
  // providers — the quota resets within minutes/hours. Suspend only for the
  // retry window the error advertises instead of escalating to the 24h
  // tier-2 ban, which previously killed the only free LLM for a whole day.
  const quotaMs = dailyQuotaResetMs(error);
  if (quotaMs !== null) {
    next.suspended = true;
    next.suspendedUntil = Date.now() + quotaMs;
    next.open = true;
    console.warn(`🔌 Provider ${provider}: daily quota exhausted — suspending ${Math.round(quotaMs / 60000)}min (quota resets, not a dead account)`);
    try {
      const { simpleRedisManager } = await import('../agent/redis-simple');
      if (simpleRedisManager.isRedisConnected()) {
        await simpleRedisManager.setWithTTL(CB_KEY(provider), next, Math.ceil(quotaMs / 1000));
      }
    } catch { /* Redis unavailable */ }
    cbMemory[provider] = next;
    return;
  }

  // Systemic account errors (402 insufficient balance, suspended account, bad key)
  // suspend IMMEDIATELY — no point spending 4 more failures to learn the account is dead.
  if (error && isSystemicAccountError(error)) {
    next.suspended = true;
    next.suspendedUntil = Date.now() + CIRCUIT_BREAKER_SUSPEND_MS;
    next.open = true;
    console.warn(`🔌 Provider ${provider}: SUSPENDED for 24h (account error: ${error.message?.slice(0, 80)})`);
    try {
      const { simpleRedisManager } = await import('../agent/redis-simple');
      if (simpleRedisManager.isRedisConnected()) {
        await simpleRedisManager.setWithTTL(CB_KEY(provider), next, CB_SUSPEND_TTL);
      }
    } catch { /* Redis unavailable */ }
    cbMemory[provider] = next;
    return;
  }

  // Tier 2: Auto-suspend after 5 consecutive failures (24h).
  // EXCEPTION — 'freepool' is a pool of independent endpoints with their own
  // cooldowns (ENDPOINT_COOLDOWNS): a cascade failure means "all alive
  // endpoints failed this call", not that the pool is dead. Banning the whole
  // pool for 24h because groq+cerebras+nvidia happened to 5xx together used
  // to take down every free lane at once (audit finding). Cap at tier-1.
  if (next.failures >= CIRCUIT_BREAKER_SUSPEND_THRESHOLD && provider !== 'freepool') {
    next.suspended = true;
    next.suspendedUntil = Date.now() + CIRCUIT_BREAKER_SUSPEND_MS;
    next.open = true;
    console.warn(`🔌 Provider ${provider}: AUTO-SUSPENDED for 24h (${next.failures} consecutive failures — likely dead: low balance, suspended account, or persistent outage)`);
    // Use longer TTL for suspended providers
    try {
      const { simpleRedisManager } = await import('../agent/redis-simple');
      if (simpleRedisManager.isRedisConnected()) {
        await simpleRedisManager.setWithTTL(CB_KEY(provider), next, CB_SUSPEND_TTL);
      }
    } catch { /* Redis unavailable */ }
    cbMemory[provider] = next;
    return;
  }

  // Tier 1: Open circuit after 3 failures (60s cooldown)
  if (next.failures >= CIRCUIT_BREAKER_THRESHOLD) {
    next.open = true;
    console.warn(`⚡ Circuit breaker OPEN for ${provider} (${next.failures} consecutive failures)`);
  }
  await setCBState(provider, next);
}

/**
 * Deterministic errors: retrying is waste, and tripping the circuit breaker
 * is unnecessary (these are per-call issues, not provider-wide outages).
 * Examples: unparseable JSON, empty content, finish_reason=length.
 */
/**
 * Daily-quota rate limits (free tiers: Groq TPD, OpenRouter daily caps, …)
 * return 429 but resolve on quota reset — suspend only for the advertised
 * retry window, never the 24h tier-2 path. Returns ms until reset, or null.
 */
function dailyQuotaResetMs(error: any): number | null {
  const msg = String(error?.message ?? "").toLowerCase();
  if (!/429|rate limit/.test(msg)) return null;
  // Groq embeds the reset window: "Please try again in 6m41.76s" — honor it
  // for ANY 429. Per-minute limits (TPM/RPM) resolve in seconds; counting
  // them as consecutive failures escalated a 46-way parallel reader fan-out
  // into a 24h freepool ban and killed the whole free run.
  const m = /try again in\s+(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+(?:\.\d+)?)s)?/i.exec(error?.message ?? "");
  if (m && (m[1] || m[2] || m[3])) {
    const ms = (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1000;
    if (ms > 0) return Math.min(ms + 60_000, 2 * 3_600_000); // hint + 1min buffer, cap 2h
  }
  if (msg.includes("per minute") || msg.includes("tpm") || msg.includes("rpm")) {
    return 60_000; // per-minute window without parseable hint
  }
  if (!(msg.includes("per day") || msg.includes("tpd") || msg.includes("daily"))) return null;
  return 30 * 60_000; // no parseable hint — modest 30min suspension
}

function isDeterministicError(error: Error): boolean {
  const msg = (error.message || "").toLowerCase();
  return msg.includes("unparseable json") ||
    msg.includes("empty content") ||
    msg.includes("finish_reason=length") ||
    msg.includes("non-parseable json");
}

/**
 * Systemic account errors: retrying is waste (won't resolve), but these ARE
 * provider-wide outages — the circuit breaker SHOULD trip so subsequent calls
 * skip this provider entirely instead of wasting time on a dead account.
 * Examples: suspended account, insufficient balance, invalid API key.
 */
function isSystemicAccountError(error: any): boolean {
  // OpenAI SDK surfaces quota exhaustion as error.code="credit_balance_exhausted"
  // / error.type="insufficient_quota" — check structured fields first so a dead
  // account suspends instantly instead of burning retries on every call.
  const code = String(error?.code ?? error?.error?.code ?? "").toLowerCase();
  const type = String(error?.type ?? error?.error?.type ?? "").toLowerCase();
  if (
    code.includes("insufficient_quota") ||
    code.includes("credit_balance") ||
    code.includes("billing_hard_limit") ||
    type.includes("insufficient_quota")
  ) {
    return true;
  }
  const msg = (error.message || "").toLowerCase();
  return msg.includes("suspended") ||
    msg.includes("insufficient balance") ||
    msg.includes("insufficient_quota") ||
    msg.includes("credit_balance_exhausted") ||
    msg.includes("no credits remaining") ||
    msg.includes("credit balance is too low") ||
    msg.includes("credit balance too low") ||
    msg.includes("authentication") ||
    msg.includes("invalid api key");
}

/** Non-retryable = deterministic + systemic account errors. */
function isTerminalError(error: Error): boolean {
  return isDeterministicError(error) || isSystemicAccountError(error);
}

async function recordProviderSuccess(provider: string): Promise<void> {
  await setCBState(provider, { failures: 0, lastFailure: 0, open: false });
}

// ============================================================================
// CLIENTS
// ============================================================================
let openaiClient: OpenAI | null = null;
let deepseekClient: OpenAI | null = null;
let glmClient: OpenAI | null = null;
let anthropicClient: Anthropic | null = null;
let kimiClient: OpenAI | null = null;
let googleClient: OpenAI | null = null;

function getOpenAIClient(): OpenAI | null {
  // OpenAI is not part of the funded stack (deepseek/glm/kimi/anthropic). A
  // stale or invalid OPENAI_API_KEY used to route real calls — including a
  // streaming reroute of anthropic→openai — into 401 storms (fact_check
  // degraded through canary 10). Explicit opt-in only.
  if (env.NOMOSX_ENABLE_OPENAI !== '1') return null;
  if (!env.OPENAI_API_KEY) return null;
  if (!openaiClient) {
    openaiClient = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  }
  return openaiClient;
}

function getDeepSeekClient(): OpenAI | null {
  if (!env.DEEPSEEK_API_KEY) return null;
  if (!deepseekClient) {
    deepseekClient = new OpenAI({
      apiKey: env.DEEPSEEK_API_KEY,
      baseURL: env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
    });
  }
  return deepseekClient;
}

/** GLM-5.2 (z.ai) — OpenAI-compatible API, 1M context, prefix caching. */
function getGLMClient(): OpenAI | null {
  if (!env.GLM_API_KEY) return null;
  if (!glmClient) {
    glmClient = new OpenAI({
      apiKey: env.GLM_API_KEY,
      baseURL: env.GLM_BASE_URL || 'https://api.z.ai/api/paas/v4',
    });
  }
  return glmClient;
}

function getAnthropicClient(): Anthropic | null {
  if (!env.ANTHROPIC_API_KEY) return null;
  if (!anthropicClient) {
    anthropicClient = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  }
  return anthropicClient;
}

/** Kimi K3 (Moonshot AI) — OpenAI-compatible API, 1M context, 128K output, $3/$15 per M. */
function getKimiClient(): OpenAI | null {
  if (!env.MOONSHOT_API_KEY) return null;
  if (!kimiClient) {
    kimiClient = new OpenAI({
      apiKey: env.MOONSHOT_API_KEY,
      baseURL: env.MOONSHOT_BASE_URL || 'https://api.moonshot.ai/v1',
    });
  }
  return kimiClient;
}

/** Google Gemini 3.8 Flash — OpenAI-compatible endpoint, 1M context, $0.75/$3.75 per M. */
function getGoogleClient(): OpenAI | null {
  if (!env.GOOGLE_API_KEY) return null;
  if (!googleClient) {
    googleClient = new OpenAI({
      apiKey: env.GOOGLE_API_KEY,
      baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    });
  }
  return googleClient;
}

// ============================================================================
// FREEPOOL — free-tier last-resort safety net
// ============================================================================
// A single provider facade that internally cascades across free-tier
// OpenAI-compatible endpoints (Groq → Cerebras → NVIDIA NIM → OpenRouter :free
// → Mistral). It is dormant until at least one key is configured, and only
// reached once every paid provider is suspended — it is appended LAST in every
// CROSS_FAMILY_FALLBACK chain. Cost is $0; quality is degraded vs flagships
// but infinitely better than a dead pipeline.

interface FreepoolEndpoint {
  /** Keyless local endpoint (Ollama) — admitted without an API key. */
  keyless?: boolean;
  name: string;
  apiKey: string;
  baseURL: string;
  /** Model for fast/utility tasks. */
  fastModel: string;
  /** Model for reasoning/heavy tasks. */
  reasoningModel: string;
  /** Free-tier context ceiling — skip the endpoint when the request exceeds it. */
  maxContextTokens?: number;
  /** Extra max_tokens headroom for reasoning models that burn output tokens on
   *  thinking before answering — without it, low max_tokens requests truncate
   *  mid-reasoning and return empty/thinking content (observed live). */
  tokenHeadroom?: number;
  /** Ordered fallback model IDs handed to the endpoint in a single request
   *  (OpenRouter `models` array): the gateway itself falls through on
   *  rate-limit/downtime/moderation errors, so a dead pinned model doesn't
   *  burn a whole endpoint attempt. */
  modelFallbacks?: string[];
  /** Sustained tokens-per-60s budget for client-side pacing. Free tiers
   *  differ by an order of magnitude (Groq ~8K TPM vs Gemini ~100K+), so
   *  pacing is per-endpoint — a saturated Groq window must not stall calls
   *  that will land on Cerebras/Gemini. */
  tpmBudget?: number;
}

const FREEPOOL_ENDPOINTS: Array<Omit<FreepoolEndpoint, "apiKey"> & { envKey: keyof typeof env }> = [
  { name: "groq",       envKey: "GROQ_API_KEY",       baseURL: "https://api.groq.com/openai/v1",          fastModel: "openai/gpt-oss-20b",                      reasoningModel: "openai/gpt-oss-120b", maxContextTokens: 8_000, tpmBudget: 6_500 },
  // cerebras: llama-3.3-70b was retired (404 model_not_found, verified live);
  // gpt-oss-120b is the current free-tier workhorse on this key.
  { name: "cerebras",   envKey: "CEREBRAS_API_KEY",   baseURL: "https://api.cerebras.ai/v1",              fastModel: "gpt-oss-120b",                            reasoningModel: "gpt-oss-120b", maxContextTokens: 8_000, tpmBudget: 30_000 },
  // nvidia: meta/llama-3.2-90b-vision-instruct hit end-of-life (410 Gone);
  // nemotron-3.5-lightning-30b-a3b is the verified live chat model.
  { name: "nvidia",     envKey: "NVIDIA_API_KEY",     baseURL: "https://integrate.api.nvidia.com/v1",     fastModel: "minimaxai/minimax-m3.1-flash",   reasoningModel: "nvidia/nemotron-3-ultra-550b-a55b", tokenHeadroom: 2000 },
  // openrouter: every named :free fallback probed dead (404/400 invalid id);
  // 'openrouter/free' is the maintained auto-router and returns 200.
  { name: "openrouter", envKey: "OPENROUTER_API_KEY", baseURL: "https://openrouter.ai/api/v1",            fastModel: "nvidia/nemotron-3.5-lightning:free",    reasoningModel: "nvidia/nemotron-3.5-lightning:free", tokenHeadroom: 1500, tpmBudget: 20_000,
    modelFallbacks: ["openrouter/free"] },
  { name: "mistral",    envKey: "MISTRAL_API_KEY",    baseURL: "https://api.mistral.ai/v1",               fastModel: "mistral-small-latest",                    reasoningModel: "mistral-small-latest", tpmBudget: 30_000 },
  // Google AI Studio free tier via the OpenAI-compatible endpoint — same
  // GOOGLE_API_KEY the 'google' family uses, but as a freepool safety net so
  // a glm/groq/nvidia outage never leaves the pipeline without an LLM.
  { name: "gemini",     envKey: "GOOGLE_API_KEY",     baseURL: "https://generativelanguage.googleapis.com/v1beta/openai", fastModel: "gemini-3.8-flash", reasoningModel: "gemini-3.8-flash", maxContextTokens: 60_000, tpmBudget: 100_000 },
  // Cohere trial key via the OpenAI-compatibility endpoint — free tier,
  // independent infra from every other freepool member.
  { name: "cohere",     envKey: "COHERE_API_KEY",     baseURL: "https://api.cohere.com/compatibility/v1", fastModel: "command-a-03-2025", reasoningModel: "command-a-03-2025", maxContextTokens: 60_000, tpmBudget: 30_000 },
  // Ollama local floor (A6) — the always-available last resort: no key,
  // no network dependency, CPU inference. Keyless localhost endpoint.
  { name: "ollama", envKey: "OLLAMA_LOCAL_ENABLED" as never, baseURL: "http://127.0.0.1:11434/v1", fastModel: "qwen2.5:1.5b-instruct-q4_k_m", reasoningModel: "qwen2.5:3b-instruct-q4_k_m", maxContextTokens: 32_000, tpmBudget: 100_000, keyless: true },
  // HuggingFace Inference Providers router — OpenAI-compatible, free monthly
  // credits on the account. Routes across hosted providers automatically.
  { name: "huggingface", envKey: "HF_TOKEN",          baseURL: "https://router.huggingface.co/v1", fastModel: "Qwen/Qwen2.5-7B-Instruct", reasoningModel: "Qwen/Qwen2.5-72B-Instruct", maxContextTokens: 32_000, tpmBudget: 15_000 },
];

function getFreepoolEndpoints(): FreepoolEndpoint[] {
  const endpoints: FreepoolEndpoint[] = [];
  for (const e of FREEPOOL_ENDPOINTS) {
    const apiKey = env[e.envKey] as string | undefined;
    if ((e as { keyless?: boolean }).keyless) {
      // Local endpoints: no key — admitted when the daemon answers (probed
      // per-call; a dead daemon just fails fast to the next endpoint).
      const { envKey: _omit, ...rest } = e;
      endpoints.push({ ...rest, apiKey: 'ollama-local' } as never);
    } else if (apiKey) {
      const { envKey: _omit, ...rest } = e;
      endpoints.push({ ...rest, apiKey });
    }
  }
  return endpoints;
}

const freepoolClients = new Map<string, OpenAI>();

/**
 * Per-endpoint cooldowns: a quota-dead endpoint (Groq TPD, OpenRouter
 * free-models-per-day) used to be retried on EVERY call — wasted latency,
 * 429 spam, and circuit-breaker failure accumulation on the whole freepool
 * family. After a quota error the endpoint is skipped until its reset:
 *  - "try again in Xm Ys" hints → now + hint (+30s slack)
 *  - OpenRouter "free-models-per-day" → next UTC midnight (daily reset)
 *  - other 429s without a hint → 5min conservative cooldown
 * Non-quota errors (timeouts, 5xx, empty content) do NOT cool the endpoint —
 * they may be transient and the next call can legitimately retry it.
 */
const ENDPOINT_COOLDOWNS = new Map<string, number>();

function endpointCooldownMs(err: Error): number | null {
  const msg = err.message ?? "";
  // Permanent endpoint death (410 Gone, revoked keys, suspended accounts,
  // confirmed auth failures) — retrying every call wastes budget; cool for
  // 24h so the mesh skips it. Auth errors are endpoint-scoped here (the key
  // belongs to that provider account), not provider-pool bans.
  if (/\b410\b|\bgone\b|model.*(not found|does not exist|decommissioned|end.of.life)|account.*(suspended|disabled)|insufficient.*balance|no credits|\b401\b|invalid.{0,20}api.?key|unauthorized|authentication.{0,20}(fail|error|invalid)/i.test(msg)) {
    return 24 * 60 * 60_000;
  }
  const is429 = /429|rate.?limit|tokens per day|requests per day|TPD|RPD|quota|free-models-per-day/i.test(msg);
  if (!is429) return null;
  const minSec = msg.match(/try again in\s+(\d+)m(?:\s*([\d.]+)s)?/i);
  if (minSec) return (parseInt(minSec[1], 10) * 60 + Math.ceil(parseFloat(minSec[2] ?? "0"))) * 1000 + 30_000;
  const secOnly = msg.match(/try again in\s+([\d.]+)s/i);
  if (secOnly) return Math.ceil(parseFloat(secOnly[1])) * 1000 + 30_000;
  if (/free-models-per-day|per.?day|daily/i.test(msg)) {
    const now = new Date();
    const midnightUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    return Math.max(60_000, midnightUtc - Date.now());
  }
  return 5 * 60_000;
}

function getFreepoolClient(endpoint: FreepoolEndpoint): OpenAI {
  let client = freepoolClients.get(endpoint.name);
  if (!client) {
    // Native fetch: the SDK's default fetch stack fails to reach
    // integrate.api.nvidia.com on some networks (APIConnectionError while
    // raw fetch succeeds) — verified live 2026-10.
    client = new OpenAI({ apiKey: endpoint.apiKey, baseURL: endpoint.baseURL, fetch: globalThis.fetch as any });
    freepoolClients.set(endpoint.name, client);
  }
  return client;
}

/**
 * Estimate prompt size in tokens (chars/4 heuristic — no tokenizer dep).
 * Used to skip freepool endpoints whose free-tier context can't hold the call.
 */
function estimatePromptTokens(request: LLMRequest): number {
  let chars = 0;
  for (const m of request.messages) chars += (m.content?.length ?? 0);
  return Math.ceil(chars / 4);
}

// Free-tier endpoints have small TPM windows (Groq free: 8K TPM). Unbounded
// fan-outs (46 parallel reader extractions) guarantee 429 storms that used
// to escalate into the 24h provider ban. Serialize freepool calls AND pace
// them on a rolling 60s token budget PER ENDPOINT — each provider has its
// own quota, so a saturated Groq window must not stall a call that will be
// served by Cerebras or Gemini.
const DEFAULT_FREEPOOL_TPM_BUDGET = 8_000;
// Entries are pushed with the pre-call estimate, then corrected to actual
// usage on completion — estimates (prompt + max_tokens) overshoot real
// consumption ~2x on short completions and halve free-tier throughput.
const freepoolWindows = new Map<string, Array<{ t: number; est: number; actual?: number }>>();
async function paceFreepool(endpointName: string, tpmBudget: number, estimatedTokens: number): Promise<void> {
  const now = Date.now();
  let window = freepoolWindows.get(endpointName);
  if (!window) { window = []; freepoolWindows.set(endpointName, window); }
  while (window.length && now - window[0].t > 60_000) window.shift();
  const used = window.reduce((s, e) => s + (e.actual ?? e.est), 0);
  const over = used + estimatedTokens - tpmBudget;
  if (over > 0 && window.length) {
    const waitMs = Math.max(0, 60_000 - (now - window[0].t)) + 250;
    if (waitMs > 500) console.log(`   ↳ freepool TPM pacing (${endpointName}): waiting ${Math.round(waitMs / 1000)}s (window ${used}+${estimatedTokens} tok)`);
    await new Promise(r => setTimeout(r, waitMs));
  }
  window.push({ t: Date.now(), est: estimatedTokens });
}
export function recordFreepoolUsage(endpointName: string, tokens: number): void {
  const window = freepoolWindows.get(endpointName);
  if (!window) return;
  // Correct the most recent uncorrected entry — calls are serialized, so it
  // is always this call's own entry.
  for (let i = window.length - 1; i >= 0; i--) {
    if (window[i].actual === undefined) { window[i].actual = tokens; return; }
  }
}
// Per-endpoint serialization, NOT global: the old single freepoolChain
// queued every LLM call in the run (reader fan-out, analyst passes, critic
// stages, Delphi, swarm votes — 500+ calls) strictly one-at-a-time, which
// is what pushed live runs into the 120min wall-clock kill. TPM pacing is
// already per-endpoint, so ordering only needs to hold per endpoint: calls
// rotate first-choices across endpoints and now genuinely run in parallel
// (~1 concurrent call per alive endpoint instead of 1 total).
const freepoolEndpointChains = new Map<string, Promise<unknown>>();
const freepoolEndpointLastCall = new Map<string, number>();
function enqueueOnEndpoint<T>(endpointName: string, fn: () => Promise<T>): Promise<T> {
  const prev = freepoolEndpointChains.get(endpointName) ?? Promise.resolve();
  const run = prev.then(async () => {
    // Rate limiter (user directive 2026-12-15): serialization alone lets
    // back-to-back jury mono calls land in the same RPM window — the v11/v12
    // 429-storm shape. NIM free tier is the tightest (~40 RPM shared across
    // the account); space consecutive calls so a burst spreads over windows.
    const minInterval = endpointName === 'nvidia'
      ? Number(process.env.NOMOSX_NIM_MIN_INTERVAL_MS) || 2_000
      : Number(process.env.NOMOSX_FREEPOOL_MIN_INTERVAL_MS) || 400;
    const elapsed = Date.now() - (freepoolEndpointLastCall.get(endpointName) ?? 0);
    if (elapsed < minInterval) await new Promise(r => setTimeout(r, minInterval - elapsed));
    try {
      return await fn();
    } finally {
      freepoolEndpointLastCall.set(endpointName, Date.now());
    }
  });
  freepoolEndpointChains.set(endpointName, run.then(() => {}, () => {}));
  return run;
}

/** Derive the model family from a served model id — the granularity the
 *  jury independence rule actually needs (a host is not a family). */
export function modelFamilyOf(modelId: string): string {
  const m = modelId.toLowerCase();
  if (m.includes('qwen')) return 'qwen';
  if (m.includes('nemotron')) return 'nemotron';
  if (m.includes('minimax')) return 'minimax';
  if (m.includes('deepseek')) return 'deepseek';
  if (m.includes('glm')) return 'glm';
  if (m.includes('kimi') || m.includes('moonshot')) return 'kimi';
  if (m.includes('llama') || m.includes('meta/')) return 'llama';
  if (m.includes('gemini') || m.includes('gemma')) return 'google';
  if (m.includes('mistral') || m.includes('mixtral')) return 'mistral';
  if (m.includes('command')) return 'cohere';
  if (m.includes('gpt-oss') || m.includes('openai/')) return 'gpt-oss';
  if (m.includes('claude')) return 'anthropic';
  return m.split('/')[0] || 'unknown';
}

/** A pinned call answered by another family is an error, never a vote. */
export function assertPinnedModelServed(pinned: string | undefined, served: string | undefined | null): void {
  if (!pinned || !served) return;
  const want = modelFamilyOf(pinned);
  const got = modelFamilyOf(served);
  if (got !== want) throw new Error(`pinned model ${pinned} was answered by ${served} (${got}, not ${want})`);
}

async function callFreepool(request: LLMRequest, signal?: AbortSignal): Promise<LLMResponse> {
  return callFreepoolInner(request, signal);
}

let freepoolCallSeq = 0;

async function callFreepoolInner(request: LLMRequest, signal?: AbortSignal): Promise<LLMResponse> {
  const baseEndpoints = getFreepoolEndpoints();
  if (baseEndpoints.length === 0) throw new Error("freepool: no free-tier key configured");
  // Round-robin the cascade start: groq-first ordering funnelled EVERY call
  // through one TPM window (59s pacing waits observed live) and made all
  // swarm ballots report the same model family — failing the ≥2-families
  // election check on genuinely diverse free-tier models. Rotating spreads
  // TPM load and lets cohere/cerebras/hf serve their share. Dead endpoints
  // still self-eject via cooldowns.
  const rot = freepoolCallSeq++ % baseEndpoints.length;
  let endpoints = [...baseEndpoints.slice(rot), ...baseEndpoints.slice(0, rot)];
  // Jury seating / pinned routing: restrict the cascade to one endpoint.
  if (request.forceEndpoint) {
    endpoints = endpoints.filter(e => e.name === request.forceEndpoint);
    if (endpoints.length === 0) throw new Error(`freepool: forced endpoint "${request.forceEndpoint}" not available (key missing or unknown)`);
  }

  const task = normalizeTask(request.task);
  const isFast = FAST_TASKS.has(task);
  // TPM estimate must mirror the ACTUAL request budget sent below
  // (`Math.max(request.maxTokens ?? 4000, 1000) + ep.tokenHeadroom`) — the old
  // `?? 1500` default undercounted ~2.7x and let bursts overshoot free-tier
  // TPM, producing 429 cascades (audit finding).
  const promptTokens = estimatePromptTokens(request);
  let lastError: Error | null = null;
  const cooledNames: string[] = [];

  for (const ep of endpoints) {
    if (ep.maxContextTokens && promptTokens > ep.maxContextTokens) continue;
    const cooledUntil = ENDPOINT_COOLDOWNS.get(ep.name) ?? 0;
    if (Date.now() < cooledUntil) {
      cooledNames.push(`${ep.name}(+${Math.round((cooledUntil - Date.now()) / 60000)}m)`);
      continue;
    }
    // Pace + call serialized per endpoint: the TPM window accounting stays
    // atomic (no burst over quota) while different endpoints serve calls in
    // parallel. The cascade still walks endpoints in rotated order — a call
    // only queues behind calls that will actually hit the same endpoint.
    // The endpoint ceiling yields to an explicit per-request budget when the
    // caller asked for more — measured 2026-12-23: NIM's slow seats (qwen
    // 59-90s jitter, nemotron 17-80s) straddle the 90s default, and the TPM
    // pacing wait INSIDE the envelope pushed genuinely-answerable calls past
    // the ceiling. A jury that says timeoutMs: 220s means it.
    const epTimeoutMs = Math.max(
      Number(process.env.NOMOSX_FREEPOOL_ENDPOINT_TIMEOUT_MS) || 90_000,
      request.timeoutMs ?? 0,
    );
    const epSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(epTimeoutMs)])
      : AbortSignal.timeout(epTimeoutMs);
    try {
      const result = await enqueueOnEndpoint(ep.name, async () => {
        const estMaxTokens = Math.max(request.maxTokens ?? 4000, 1000) + (ep.tokenHeadroom ?? 0);
        await paceFreepool(ep.name, ep.tpmBudget ?? DEFAULT_FREEPOOL_TPM_BUDGET, promptTokens + estMaxTokens);
        const model = request.forceModel ?? (isFast ? ep.fastModel : ep.reasoningModel);
        const client = getFreepoolClient(ep);
        const callParams = (jsonMode: boolean) => ({
          model,
          messages: request.messages as any,
          temperature: request.temperature ?? 0.2,
          max_tokens: Math.max(request.maxTokens ?? 4000, 1000) + (ep.tokenHeadroom ?? 0),
          ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
          ...(request.tools?.length ? { tools: request.tools as any } : {}),
          // OpenRouter caps the `models` array at 3 entries — model + 2 fallbacks.
          // A PINNED model never carries fallbacks: OpenRouter would answer with
          // any free model and the vote would still be filed under the pinned
          // family (jury independence, no silent fallback).
          ...(!request.forceModel && ep.modelFallbacks?.length ? { models: [model, ...ep.modelFallbacks].slice(0, 3) } : {}),
          // Thinking toggle (NIM qwen/nemotron reasoning models): off means the
          // whole output budget goes to the answer, not the reasoning trace.
          ...(request.disableThinking ? { chat_template_kwargs: { enable_thinking: false }, reasoning_effort: 'none' } : {}),
        }) as any;
        let completion;
        try {
          completion = await client.chat.completions.create(callParams(!!request.jsonMode), { signal: epSignal });
        } catch (firstErr) {
          // Groq (and some OpenAI-compatible free tiers) validate JSON-mode
          // OUTPUT server-side: when the model emits non-JSON the API returns
          // HTTP 400 "Failed to validate JSON" — the call is wasted even though
          // the model can produce parseable JSON text without the constraint.
          // Retry once without response_format; the caller's parse-repair layer
          // handles the raw JSON content.
          if (request.jsonMode && /failed to (validate|generate) json/i.test((firstErr as Error)?.message ?? '')) {
            console.warn(`   ↳ freepool/${ep.name}: server-side JSON validation failed — retrying without response_format`);
            completion = await client.chat.completions.create(callParams(false), { signal: epSignal });
          } else {
            throw firstErr;
          }
        }
        const content = completion.choices?.[0]?.message?.content ?? "";
        if (!content) throw new Error(`freepool/${ep.name} returned empty content`);
        assertPinnedModelServed(request.forceModel, completion.model);
        const tokensInput = completion.usage?.prompt_tokens ?? promptTokens;
        const tokensOutput = completion.usage?.completion_tokens ?? 0;
        recordFreepoolUsage(ep.name, tokensInput + tokensOutput);
        console.log(`   ↳ freepool via ${ep.name}/${model}`);
        return {
          content,
          model: `${ep.name}/${model}`,
          provider: "freepool" as const,
          family: "freepool" as const,
          effectiveFamily: modelFamilyOf(model),
          finishReason: (completion.choices?.[0]?.finish_reason ?? undefined) as any,
          tokensInput,
          tokensOutput,
          costUsd: 0,
          cached: false,
        };
      });
      return result;
    } catch (err) {
      lastError = err as Error;
      const cd = endpointCooldownMs(err as Error);
      if (cd) {
        ENDPOINT_COOLDOWNS.set(ep.name, Date.now() + cd);
        console.log(`   ↳ freepool/${ep.name} quota-dead — cooling ${Math.round(cd / 60000)}min`);
      }
      console.error(`   ↳ freepool/${ep.name} failed: ${(err as Error).message}`);
    }
  }
  if (!lastError && cooledNames.length) {
    throw new Error(`freepool: all endpoints quota-cooled (${cooledNames.join(", ")})`);
  }
  throw lastError ?? new Error("freepool: all free-tier endpoints failed");
}

function getClientForProvider(provider: LLMProvider): OpenAI | Anthropic | null {
  switch (provider) {
    case "deepseek": return getDeepSeekClient();
    case "glm": return getGLMClient();
    case "openai": return getOpenAIClient();
    case "anthropic": return getAnthropicClient();
    case "kimi": return getKimiClient();
    case "google": return getGoogleClient();
    // Sentinel: the provider is "configured" when ≥1 free key exists. The real
    // per-endpoint clients are created lazily inside callFreepool.
    case "freepool": {
      const [first] = getFreepoolEndpoints();
      return first ? getFreepoolClient(first) : null;
    }
  }
}

// ============================================================================
// TASK-BASED RESOLUTION (single source of truth: TASK_ASSIGNMENT)
// ============================================================================

/**
 * Resolve the primary provider for a request.
 * Priority: explicit request.provider > opposite-family rule (fact_check /
 * citation_verification with producerFamily) > TASK_ASSIGNMENT table.
 * Legacy request.model (e.g. "gpt-4o") is honored only if explicitly set AND
 * no task is given — this keeps old call sites working during migration but
 * task-based routing always wins once a task is specified.
 */
function resolvePrimaryProvider(request: LLMRequest): LLMProvider {
  if (request.provider) return request.provider;

  const task = normalizeTask(request.task);

  // Opposite-family rule: fact_check / citation_verification
  // must run on a DIFFERENT family than the one that produced the text being
  // checked (anti blind-spot confirmation bias).
  if (request.producerFamily && (task === "fact_check" || task === "citation_verification")) {
    const opposite = OPPOSITE_FAMILY[request.producerFamily];
    const oppositeProvider = FAMILY_PROVIDER[opposite];
    if (getClientForProvider(oppositeProvider) && !isCircuitOpenSync(oppositeProvider)) {
      return oppositeProvider;
    }
    // Opposite family unavailable — fall through to task default
  }

  // Explicit legacy model string without a task — infer provider from prefix
  if (!request.task && request.model) {
    const m = request.model;
    if (m.startsWith("claude")) return "anthropic";
    if (m.startsWith("deepseek")) return "deepseek";
    if (m.startsWith("glm")) return "glm";
    if (m.startsWith("gpt-")) return "openai";
  }

  return TASK_ASSIGNMENT[task].provider;
}

/** Tasks whose output JUDGES text another model produced. */
export const JUDGE_TASKS: ReadonlySet<LLMTask> = new Set<LLMTask>([
  "fact_check", "citation_verification", "elenchus", "stress_test", "final_judge",
]);

/**
 * Judge ≠ producer must hold on the EFFECTIVE provider, not only in the
 * routing table: when the assigned judge family is down, the cross-family
 * chain starts with kimi — the analyst's own family — and the note ends up
 * judged by its producer (observed in prod 2026-11-30: deepseek suspended,
 * every judge ran on kimi). Strips the producer's provider from the chain.
 * The producer defaults to the analyst_brief provider when the caller did
 * not declare one. Never empties the chain: a degraded judge beats none.
 */
export function applyJudgeIndependence<P extends string>(
  task: LLMTask,
  producerFamily: LLMFamily | undefined,
  chain: readonly P[],
): P[] {
  if (!JUDGE_TASKS.has(task)) return [...chain];
  const banned: string = producerFamily ? FAMILY_PROVIDER[producerFamily] : TASK_ASSIGNMENT.analyst_brief.provider;
  const filtered = chain.filter(p => p !== banned);
  // v13 post-mortem: the old fallback restored the BANNED provider when the
  // filter emptied the chain ("a degraded judge beats none") — that is
  // self-judgment by design, exactly what the run contract forbids. Empty
  // stays empty: the caller surfaces judge_unavailable instead.
  return filtered;
}

/** Terminal error: a call that would breach the run independence contract
 *  is never even attempted — no retry, no fallback, no network spend. */
export class LLMContractViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LLMContractViolationError';
  }
}

/** Judge-side roles where the producer family must never sit — jury, council,
 *  final judge, and every verification task (directive 2026-12-21). */
export const CONTRACT_JUDGE_TASKS: ReadonlySet<LLMTask> = new Set<LLMTask>([
  'fact_check', 'citation_verification', 'elenchus', 'stress_test', 'final_judge', 'harvard_council',
]);

/** The run independence contract, enforced inside callLLM on EVERY provider
 *  attempt — primary, fallback, or caller-explicit override. v13 post-mortem:
 *  chain-build-time filters were bypassed by callers passing an explicit
 *  provider (critic severe-pair confirmer picked kimi for reader_v3) and by
 *  routing-table entries violating the contract themselves (harvard_council
 *  on glm). A violation here is a configuration bug — it must surface as an
 *  error, never as a silently self-judged publication. */
export function assertLlmRunContract(task: LLMTask, provider: LLMProvider, model?: string | null): void {
  const t = normalizeTask(task);
  // 1. Kimi is reserved for final_judge ONLY — no other role, ever.
  if (provider === 'kimi' && t !== 'final_judge' && t !== 'fact_check') {
    // fact_check exception (user directive 2026-12-24): kimi is explicitly
    // authorized for batched sense/analysis control — it is not the producer.
    // Still excluded from jury seats and every other role.
    throw new LLMContractViolationError(
      `run-contract violation: kimi must serve final_judge only — refusing ${t} on kimi (no call attempted)`,
    );
  }
  // 2. The producer family never judges: jury, council, final judge,
  //    verification tasks. Producer = the analyst provider (glm in the v13
  //    regime) — resolved live so a future re-pin updates the contract.
  const producerProvider = TASK_ASSIGNMENT.analyst_brief.provider as LLMProvider;
  if (CONTRACT_JUDGE_TASKS.has(t) && provider === producerProvider) {
    throw new LLMContractViolationError(
      `run-contract violation: producer family '${producerProvider}' cannot sit in judge role '${t}' — refusing (no call attempted)`,
    );
  }
  // 3. Pinned freepool models (jury seats): the family hides in the model id
  //    — a glm-flavored seat would be the producer judging itself.
  if (provider === 'freepool' && model && CONTRACT_JUDGE_TASKS.has(t)) {
    const m = model.toLowerCase();
    if (m.includes('glm') || m.includes(producerProvider)) {
      throw new LLMContractViolationError(
        `run-contract violation: pinned jury model '${model}' is the producer family — refusing ${t} (no call attempted)`,
      );
    }
  }
}

/**
 * Resolve the model name for a given provider handling a given task.
 * On the task's assigned provider, use the assigned model. On a FALLBACK
 * provider (cross-family failover), pick the provider's fast/reasoning model
 * based on whether the task is categorized as fast.
 */
function resolveModelForTask(provider: LLMProvider, task: LLMTask): string {
  const assignment = TASK_ASSIGNMENT[task];
  if (provider === assignment.provider) return assignment.model;

  const isFast = FAST_TASKS.has(task);
  switch (provider) {
    case "deepseek":
      return isFast ? (env.DEEPSEEK_MODEL_FAST || "deepseek-flash") : (env.DEEPSEEK_MODEL_REASONING || DEEPSEEK_PRO);
    case "glm":
      return isFast ? (env.GLM_MODEL_FAST || GLM_FAST) : (env.GLM_MODEL || GLM_WRITER);
    case "openai":
      return isFast ? "gpt-6-luna" : (env.OPENAI_MODEL || "gpt-6-sol");
    case "anthropic":
      return isFast ? "claude-sonnet-5" : "claude-opus-5-5";
    case "kimi":
      return env.KIMI_MODEL || KIMI_PRO;
    case "google":
      return "gemini-3.8-flash";
    case "freepool":
      // The concrete model is chosen per-endpoint inside callFreepool —
      // "auto" only feeds the cache key and logs.
      return "auto";
  }
}

/**
 * Effective timeout for a provider handling a task. Configurable via
 * PROVIDER_DEFAULT_TIMEOUT_MS / TASK_ASSIGNMENT, never below PROVIDER_MIN_TIMEOUT_MS
 * (GLM's floor is 120s to accommodate 30-90s first-token latency on large contexts).
 */
function getCallTimeout(provider: LLMProvider, task: LLMTask, overrideMs?: number): number {
  const assignment = TASK_ASSIGNMENT[task];
  if (typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0) {
    return Math.max(overrideMs, PROVIDER_MIN_TIMEOUT_MS[provider]);
  }
  // On fallback providers, keep the task's assigned timeout as a floor:
  // a heavy task (300s on Kimi) must NOT drop to the provider default (60s)
  // when failing over — that guarantees a second timeout.
  const taskTimeout = provider === assignment.provider
    ? assignment.timeoutMs
    : Math.max(assignment.timeoutMs, PROVIDER_DEFAULT_TIMEOUT_MS[provider]);
  return Math.max(taskTimeout, PROVIDER_MIN_TIMEOUT_MS[provider]);
}

/** Public helper: what model would this task+provider resolve to? (used by callers that want to know). */
export function getModelForTask(task: LLMTask, provider?: LLMProvider): string {
  const normalized = normalizeTask(task);
  const resolvedProvider = provider ?? TASK_ASSIGNMENT[normalized].provider;
  return resolveModelForTask(resolvedProvider, normalized);
}

/** Public helper: the primary provider a task routes to (family === provider 1:1
 *  today — used by tests asserting judge ≠ producer assignments). */
export function getProviderForTask(task: LLMTask): LLMProvider {
  return TASK_ASSIGNMENT[normalizeTask(task)].provider;
}

export interface LLMRequest {
  messages: Array<{ role: "system" | "user" | "assistant" | "tool"; content: string; tool_call_id?: string; tool_calls?: ToolCall[] }>;
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  /** Legacy explicit override — prefer `task` for new call sites. */
  model?: string;
  /** Explicit provider override — bypasses TASK_ASSIGNMENT. Use sparingly. */
  provider?: LLMProvider;
  /** Freepool-only: force a specific endpoint (e.g. "nvidia") and/or model id.
   *  Jury seating uses this to pin jurors to specific model families on shared
   *  endpoints — independence is at the MODEL family level, not the host. */
  forceEndpoint?: string;
  forceModel?: string;
  /** Disable reasoning/thinking on endpoints that support the toggle (NIM
   *  qwen/nemotron): thinking burns the output budget before the answer. */
  disableThinking?: boolean;
  task?: LLMTask;
  enableCache?: boolean;
  /** Family that produced the text being verified — required for opposite-family rule to activate. */
  producerFamily?: LLMFamily;
  /** F-B12: Per-call cost cap in USD. If the response exceeds this, throw to trigger failover. */
  maxCostUsd?: number;
  /** Optional per-call wall-clock bound in milliseconds. Provider minimums still apply. */
  timeoutMs?: number;
  /** Trace/run ID for observability (Langfuse, durable execution, etc.) */
  runId?: string;
  /** Trace name for observability. Default: the task name. */
  traceName?: string;
  /** Tool definitions for function/tool calling (ReAct pattern). When provided,
   * the model can request tool executions instead of (or before) producing a
   * final answer. The caller is responsible for executing the tools and
   * feeding results back via a `tool` role message. */
  tools?: ToolDefinition[];
  /** Controls tool selection: "auto" (model decides), "required" (must call a tool),
   * "none" (don't call tools). Default: "auto" when tools are provided. */
  toolChoice?: "auto" | "required" | "none";
}

/** A tool/function that the LLM can call during reasoning (ReAct pattern). */
export interface ToolDefinition {
  /** Function name — verbs, snake_case (e.g., "search_sources"). */
  name: string;
  /** One-two sentences: what it does, when to use, when NOT to use. */
  description: string;
  /** JSON Schema for the parameters object. */
  parameters: {
    type: "object";
    properties: Record<string, {
      type: string;
      description: string;
      enum?: string[];
      default?: any;
    }>;
    required?: string[];
  };
}

/** A tool call requested by the LLM. */
export interface ToolCall {
  id: string;
  /** The function name to call. */
  name: string;
  /** JSON-stringified arguments matching the tool's parameter schema. */
  arguments: string;
}

export interface LLMResponse {
  content: string;
  provider: LLMProvider;
  model: string;
  family: LLMFamily;
  /** Model-derived family for endpoint-multiplexed providers (freepool):
   *  "qwen", "nemotron", "minimax", "glm", … — the jury dedupe/independence
   *  uses this over `family` when present: two votes through one host from
   *  different model families ARE independent; two votes of one family
   *  through different hosts are NOT. */
  effectiveFamily?: string;
  tokensInput: number;
  tokensOutput: number;
  /** Tokens served from provider-side prompt cache (GLM prefix caching), if any. */
  cachedInputTokens?: number;
  costUsd: number;
  cached: boolean;
  /** The visible answer was empty: content is the model's private reasoning. */
  fromReasoning?: boolean;
  /** Tool calls requested by the model (empty if the model produced a final answer). */
  toolCalls?: ToolCall[];
  /** Why the model stopped generating: "stop" (final answer), "tool_calls" (wants tools), "length" (token limit). */
  finishReason?: "stop" | "tool_calls" | "length" | "content_filter";
}

/**
 * Calculate cost based on provider and model, accounting for cached input
 * tokens (GLM/z.ai prefix caching bills cached tokens at costPer1kCachedInput).
 */
function calculateCost(
  provider: LLMProvider,
  model: string,
  tokensInput: number,
  tokensOutput: number,
  cachedInputTokens?: number,
): number {
  const providerConfig = MODEL_CONFIG[provider as keyof typeof MODEL_CONFIG];
  const config = (providerConfig as any)?.[model];
  if (!config || !config.costPer1kInput || !config.costPer1kOutput) return 0;

  const cached = cachedInputTokens ?? 0;
  const regularInput = Math.max(0, tokensInput - cached);
  const cachedCost = (cached / 1000) * (config.costPer1kCachedInput ?? config.costPer1kInput);
  const inputCost = (regularInput / 1000) * config.costPer1kInput;
  const outputCost = (tokensOutput / 1000) * config.costPer1kOutput;
  return cachedCost + inputCost + outputCost;
}

// ── CENTRAL COST METER ──────────────────────────────────────────────────────
// Every LLM call — buffered or streamed, success or empty-content burn —
// records its real spend here automatically. The pre-existing design relied
// on each of the ~197 call sites manually invoking addCost; only 66 did,
// and the missing ones were the heaviest (reader, compressor, analyst
// multipass). The result: displayed run cost was ~7% of real spend and the
// budget guard made decisions on phantom numbers. Central metering makes
// accounting impossible to bypass: a module that forgets addCost is still
// counted here.
export interface CostMeterEntry {
  provider: string;
  model: string;
  costUsd: number;
  tokensInput: number;
  tokensOutput: number;
  at: number;
  stream: boolean;
  /** true when the call burned tokens but its content was discarded (e.g.
   *  reasoning model returning empty content — the money is spent either way). */
  burned: boolean;
  /** routing task — the kimi-independence audit groups spend by this */
  task?: string;
}
interface CostScope {
  id: string;
  entries: CostMeterEntry[];
  totalUsd: number;
  tokensInput: number;
  tokensOutput: number;
  /** Hard ceiling: any call that would start past this total is refused
   *  (fail-closed — a runaway run dies instead of burning money). */
  capUsd?: number;
}
const COST_SCOPES = new Map<string, CostScope>();
/** Scopes currently recording — every metered call appends to all of them.
 *  One pipeline run per process is the norm, but tests/worker may overlap. */
const ACTIVE_SCOPES = new Set<string>();

export function beginCostScope(scopeId: string, opts?: { capUsd?: number }): void {
  if (!COST_SCOPES.has(scopeId)) {
    COST_SCOPES.set(scopeId, { id: scopeId, entries: [], totalUsd: 0, tokensInput: 0, tokensOutput: 0, capUsd: opts?.capUsd });
  } else if (opts?.capUsd !== undefined) {
    COST_SCOPES.get(scopeId)!.capUsd = opts.capUsd;
  }
  ACTIVE_SCOPES.add(scopeId);
}

/**
 * Fail-closed cap enforcement — invoked BEFORE any paid call starts. If any
 * active capped scope is already past its ceiling, the call is refused with
 * LLMCostLimitError (which the failover loop rethrows immediately — no retry,
 * no fallback, the run halts). Unknown cost never happens here by design:
 * every response is metered at construction, so a missing measurement means
 * the call never happened.
 */
export function assertCostScopesWithinCap(): void {
  for (const id of ACTIVE_SCOPES) {
    const scope = COST_SCOPES.get(id);
    if (!scope || scope.capUsd === undefined) continue;
    if (scope.totalUsd >= scope.capUsd) {
      throw new LLMCostLimitError(
        `cost_cap_exceeded: scope ${id} at $${scope.totalUsd.toFixed(4)} ≥ hard cap $${scope.capUsd} — refusing further spend (fail-closed)`
      );
    }
  }
}
export function endCostScope(scopeId: string): void {
  ACTIVE_SCOPES.delete(scopeId);
}
/** Raw meter entries — the v13 kimi-independence audit needs per-task
 *  granularity (proof that no kimi call served anything but final judge). */
export function getCostScopeEntries(scopeId: string): CostMeterEntry[] {
  return COST_SCOPES.get(scopeId)?.entries ?? [];
}
export function getCostScope(scopeId: string): { totalUsd: number; tokensInput: number; tokensOutput: number; calls: number; byProvider: Record<string, number>; burnedUsd: number } {
  const scope = COST_SCOPES.get(scopeId);
  if (!scope) return { totalUsd: 0, tokensInput: 0, tokensOutput: 0, calls: 0, byProvider: {}, burnedUsd: 0 };
  const byProvider: Record<string, number> = {};
  let burnedUsd = 0;
  for (const e of scope.entries) {
    byProvider[e.provider] = (byProvider[e.provider] ?? 0) + e.costUsd;
    if (e.burned) burnedUsd += e.costUsd;
  }
  return { totalUsd: scope.totalUsd, tokensInput: scope.tokensInput, tokensOutput: scope.tokensOutput, calls: scope.entries.length, byProvider, burnedUsd };
}
/** Exported for tests and for rare non-callLLM spend that must enter the books
 *  (e.g. image generation). callLLM/streamLLM invoke this internally — callers
 *  must never re-record response.costUsd through it (double counting). */
export function recordMeteredSpend(entry: CostMeterEntry): void {
  if (!ACTIVE_SCOPES.size || !(entry.costUsd > 0)) return;
  for (const id of ACTIVE_SCOPES) {
    const scope = COST_SCOPES.get(id);
    if (!scope) continue;
    scope.entries.push(entry);
    scope.totalUsd += entry.costUsd;
    scope.tokensInput += entry.tokensInput;
    scope.tokensOutput += entry.tokensOutput;
  }
}

/**
 * Call any OpenAI-compatible provider (DeepSeek, GLM, OpenAI share the same
 * chat.completions.create() shape). Anthropic has its own implementation below.
 */
async function callOpenAICompatible(
  provider: LLMProvider,
  client: OpenAI,
  model: string,
  request: LLMRequest,
  signal?: AbortSignal,
): Promise<LLMResponse> {
  // Reasoning models (deepseek-v4-pro, deepseek-reasoner) ignore
  // response_format: { type: "json_object" } and output prose/reasoning
  // traces, causing systematic JSON parse failures. When jsonMode is
  // requested, auto-substitute with the non-reasoning variant which
  // honours the parameter and returns clean JSON.
  let effectiveModel = model;
  // Jury seat pinning: forceModel overrides the task-routed model on direct
  // providers too (freepool handles its own override inside callFreepool).
  // Without this, the glm jury seat silently served GLM_JSON (glm-5.2) instead
  // of the calibrated glm-5.3-flash.
  if (request.forceModel && provider !== "freepool") {
    effectiveModel = request.forceModel;
  }
  if (request.jsonMode && provider === "deepseek") {
    const REASONING_MODELS = new Set(["deepseek-v4-pro", "deepseek-reasoner", "deepseek-r1"]);
    if (REASONING_MODELS.has(model)) {
      effectiveModel = env.DEEPSEEK_MODEL_FAST || "deepseek-flash";
    }
  }

  const normalizedTask = normalizeTask(request.task);
  const isReasoningTask = REASONING_TASKS.has(normalizedTask);
  // Thinking is only enabled for reasoning tasks in non-JSON mode (see per-provider blocks below).
  const thinkingEnabled = isReasoningTask && !request.jsonMode && !request.disableThinking;

  // Provider-specific maxTokens adjustments:
  // - GLM: thinking enabled → double budget (reasoning_content consumes tokens);
  //   disabled → no extra budget needed
  // - Kimi: reasoning_effort=low still uses some tokens, enforce min 2000
  // - DeepSeek: thinking disabled for fast tasks but enabled for reasoning, double budget
  // - OpenAI: use requested value as-is
  // GLM-5.3+ ALWAYS thinks (400: "cannot be disabled; use low, high, or
  // max") — never send `disabled`, and fast tasks get the same output-token
  // headroom as reasoning tasks (reasoning_content burns the budget →
  // empty content, same failure mode as deepseek).
  const glmAlwaysThinks = provider === "glm" && /glm-5.[3-9]|glm-[6-9]/i.test(effectiveModel);
  let effectiveMaxTokens = request.maxTokens ?? 4000;
  if (provider === "glm") {
    effectiveMaxTokens = thinkingEnabled || glmAlwaysThinks
      ? Math.max(effectiveMaxTokens * 2, 8000)
      : Math.max(effectiveMaxTokens, 1000);
    // Always-thinks models reason unboundedly on wide prompts — a 15-topic
    // triage at maxTokens 1500→8000 burns the whole cap on reasoning_content
    // and returns len=1 content. Floor 12k so the JSON answer has room.
    if (glmAlwaysThinks) effectiveMaxTokens = Math.max(effectiveMaxTokens, 12000);
  }
  if (provider === "kimi") {
    effectiveMaxTokens = Math.max(effectiveMaxTokens, 2000);
  }
  // Luna (and other reasoning-fast OpenAI models) return EMPTY content when the
  // token budget is exhausted by JSON structure — a truncated partial response
  // is never returned. reader_v3 call sites pass maxTokens 1600-3000 which is
  // not enough for multi-claim JSON extractions. Floor at 6000 — 4000 still
  // triggered finish_reason=length → ~80s kimi fallback per call.
  if (provider === "openai" && normalizedTask === "reader_v3") {
    effectiveMaxTokens = Math.max(effectiveMaxTokens, 6000);
  }
  if (provider === "deepseek") {
    // Only reserve extra budget for reasoning_content when thinking is actually on.
    effectiveMaxTokens = thinkingEnabled ? Math.max(effectiveMaxTokens * 2, 2000) : Math.max(effectiveMaxTokens, 2000);
  }
  if (provider === "google") {
    effectiveMaxTokens = Math.max(effectiveMaxTokens, thinkingEnabled ? 4000 : 1200);
  }

  // Kimi K3: always thinks, reasoning_effort controls depth (low/high/max).
  // Use "low" for fast/JSON tasks to minimize token waste, "high" for reasoning.
  // Per docs: temperature, top_p, n are fixed — do NOT pass them explicitly.
  const kimiExtraBody: Record<string, unknown> = {};
  if (provider === "kimi") {
    // thinkingEnabled (not isReasoningTask): in jsonMode the budget must go to
    // the JSON answer, not reasoning_content — otherwise content comes back empty.
    kimiExtraBody.reasoning_effort = thinkingEnabled ? "high" : "low";
  }

  // GLM-4.5/4.6 thinking control: thinking CAN be disabled — do it for
  // fast/JSON tasks, otherwise the model burns the whole budget on
  // reasoning_content and returns empty content (verified live: a 60-token
  // classification call timed out at 120s). For always-thinking models
  // (glm-5.3+) depth is controlled by root-level reasoning_effort (below).
  const glmExtraBody: Record<string, unknown> = {};
  if (provider === "glm" && !glmAlwaysThinks) {
    glmExtraBody.thinking = { type: thinkingEnabled ? "enabled" : "disabled" };
  } else if (provider === "glm" && glmAlwaysThinks && !thinkingEnabled) {
    // glm-5.3+ cannot disable thinking — but `effort:'low'` is a VERIFIED
    // working param (live 200). Without it the default effort burns the
    // whole max_tokens budget on reasoning_content and content returns
    // truncated/empty — the exact failure that killed analyst pass 1
    // (16000/16000 tokens → pass1_zero_mechanisms).
    // z.ai documents the depth control as a ROOT-level `reasoning_effort`
    // (GLM-5.2+, active while thinking.type=enabled; glm-5.3 accepts
    // low/high/max). The previous nested `thinking.effort` returned 200 but
    // nothing proves it was honoured (audit 2026-12-01, P0-5). Verify live
    // with usage.completion_tokens_details.reasoning_tokens.
    glmExtraBody.thinking = { type: "enabled" };
    glmExtraBody.reasoning_effort = "low";
  }
  // glmAlwaysThinks + thinkingEnabled: send nothing — real reasoning tasks
  // get the model's default effort; an explicit `enabled` without effort
  // risks another 400 on a param shape we can't verify offline.

  // Temperature handling per provider:
  // - Kimi K3: fixed at 1.0, must NOT be passed explicitly (API returns error)
  // - GLM-5.2: default 1.0, adjustable — use requested temperature
  // - DeepSeek: adjustable, use requested temperature
  // - OpenAI gpt-5+/gpt-6+: only supports temperature=1 (default), must NOT be passed explicitly
  // - OpenAI gpt-4o and earlier: adjustable, use requested temperature
  const effectiveTemperature = request.temperature ?? 0.2;
  const isOpenAINewModel = provider === "openai" && (effectiveModel.startsWith("gpt-5") || effectiveModel.startsWith("gpt-6"));
  const shouldSendTemperature = provider !== "kimi" && !isOpenAINewModel;

  // DeepSeek V4: thinking is ON by default. Disable for fast/JSON tasks.
  const deepseekExtraBody: Record<string, unknown> = {};
  if (provider === "deepseek") {
    deepseekExtraBody.thinking = { type: thinkingEnabled ? "enabled" : "disabled" };
  }

  const googleExtraBody: Record<string, unknown> = {};
  if (provider === "google") {
    googleExtraBody.reasoning_effort = thinkingEnabled ? "high" : "low";
  }

  // Tool calling support (ReAct pattern) — OpenAI-compatible API format.
  // DeepSeek, GLM, Kimi all support the OpenAI tool calling format.
  const toolsParam = request.tools?.length
    ? request.tools.map(t => ({
        type: "function" as const,
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters as any,
        },
      }))
    : undefined;
  const toolChoiceParam = request.tools?.length
    ? request.toolChoice === "required"
      ? "required"
      : request.toolChoice === "none"
        ? "none"
        : "auto"
    : undefined;

  // OpenAI gpt-5+/gpt-6+ models require max_completion_tokens instead of max_tokens.
  // gpt-4o and earlier, plus all other providers, still use max_tokens.
  const needsCompletionTokens = provider === "openai" && (effectiveModel.startsWith("gpt-5") || effectiveModel.startsWith("gpt-6"));

  const completion = await (provider === "glm" ? glmRateGate : <T,>(fn: () => Promise<T>) => fn())(
    () => withRetry(
      () => client.chat.completions.create({
        model: effectiveModel,
        messages: request.messages as any,
        ...(shouldSendTemperature ? { temperature: effectiveTemperature } : {}),
        ...(needsCompletionTokens
          ? { max_completion_tokens: effectiveMaxTokens }
          : { max_tokens: effectiveMaxTokens }),
        response_format: request.jsonMode ? { type: "json_object" } as any : undefined,
        ...(provider === "glm" ? glmExtraBody : {}),
        ...(provider === "kimi" ? kimiExtraBody : {}),
        ...(provider === "deepseek" ? deepseekExtraBody : {}),
        ...(provider === "google" ? googleExtraBody : {}),
        ...(toolsParam ? { tools: toolsParam } : {}),
        ...(toolChoiceParam ? { tool_choice: toolChoiceParam } : {}),
      } as any, signal ? { signal } : undefined),
      `${provider}/${effectiveModel}`,
    ),
  );

  const choice = (completion as any).choices?.[0];
  const message = choice?.message;
  let content = message?.content || "";
  let fromReasoning = false;
  // Reasoning models (GLM-5.2, DeepSeek-R1, Kimi K3) can leave `content` empty
  // and stream the answer — or exhaust the token budget — inside `reasoning_content`.
  // Fall back to it so we don't discard a whole (paid) call — BUT NOT in jsonMode,
  // where reasoning_content is prose and will never be valid JSON.
  if (!content.trim() && message?.reasoning_content && !request.jsonMode) {
    content = message.reasoning_content;
    fromReasoning = true;
  }
  const finishReason = choice?.finish_reason;
  const tokensInput = (completion as any).usage?.prompt_tokens || 0;
  const tokensOutput = (completion as any).usage?.completion_tokens || 0;
  // GLM/z.ai and Kimi K3 report prefix-cache hits here when the request prefix matched a prior call
  const cachedInputTokens = (completion as any).usage?.prompt_tokens_details?.cached_tokens || 0;

  // Extract tool calls if present (ReAct pattern)
  const rawToolCalls = message?.tool_calls;
  const toolCalls: ToolCall[] | undefined = rawToolCalls?.length
    ? rawToolCalls.map((tc: any) => ({
        id: tc.id,
        name: tc.function?.name || "",
        arguments: tc.function?.arguments || "{}",
      }))
    : undefined;

  // If the model burned tokens but produced no usable text AND no tool calls
  // (typically a reasoning model that hit `length` mid-thought), throw so
  // callLLM fails over to the next provider.
  if (!content.trim() && !toolCalls?.length) {
    // The tokens are spent either way — record the burn before discarding
    // the call, or reasoning-model waste is invisible in the books.
    recordMeteredSpend({
      provider, model: effectiveModel,
      costUsd: calculateCost(provider, effectiveModel, tokensInput, tokensOutput, cachedInputTokens || undefined),
      tokensInput, tokensOutput, at: Date.now(), stream: false, burned: true, task: request.task,
    });
    throw new Error(
      `${provider}/${effectiveModel} returned empty content (finish_reason=${finishReason}, out_tokens=${tokensOutput})`
    );
  }

  const successCost = calculateCost(provider, effectiveModel, tokensInput, tokensOutput, cachedInputTokens || undefined);
  recordMeteredSpend({
    provider, model: effectiveModel, costUsd: successCost,
    tokensInput, tokensOutput, at: Date.now(), stream: false, burned: false, task: request.task,
  });
  return {
    content,
    provider,
    model: effectiveModel,
    family: PROVIDER_FAMILY[provider],
    tokensInput,
    tokensOutput,
    cachedInputTokens: cachedInputTokens > 0 ? cachedInputTokens : undefined,
    costUsd: successCost,
    cached: false,
    toolCalls,
    ...(fromReasoning ? { fromReasoning } : {}),
    finishReason: finishReason as any,
  };
}

/**
 * OT-8: per-call cost trace. The CostLog table existed but had zero writers —
 * every autonomous decision was untraceable to provider/model/cost. Fire and
 * forget: a logging failure must never break the call path. Skipped in
 * replay mode (replayed calls cost nothing and would double-count).
 */
function persistCostLog(request: LLMRequest, response: LLMResponse, task: string, durationMs?: number): void {
  if (getLlmCassetteMode() === 'replay') return;
  const provider = response.provider;
  const model = response.model;
  const tokensInput = response.tokensInput ?? 0;
  const tokensOutput = response.tokensOutput ?? 0;
  void (async () => {
    try {
      const { prisma } = await import('../db');
      await prisma.costLog.create({
        data: {
          correlationId: request.runId ?? undefined,
          operation: task || request.task || 'llm',
          provider,
          model,
          tokensInput,
          tokensOutput,
          tokensTotal: tokensInput + tokensOutput,
          costUsd: response.costUsd ?? 0,
          metadata: {
            family: response.family,
            cached: response.cached === true,
            finishReason: response.finishReason ?? null,
            // Provider scorecard substrate: latency per (operation, provider)
            // is what lets routing learn which model actually serves each
            // task cheapest/fastest — cost alone hid 300s freepool calls.
            durationMs: durationMs ?? null,
          },
        },
      });
    } catch {
      // Logging must never break the LLM path.
    }
  })();
}

/**
 * Call Anthropic Claude
 */
/** Claude 5 thinking is model-specific: Sonnet 5.5 rejects `"disabled"` and
 *  uses `"between_tools"` as its lowest setting; Sonnet 5 / Opus 5 accept
 *  `"disabled"`; Opus 5.5 cannot disable adaptive thinking at all. */
export function anthropicThinkingParam(model: string, isNewClaude: boolean, shouldThink: boolean): { thinking?: { type: "between_tools" | "disabled" } } {
  if (!isNewClaude || shouldThink) return {};
  if (model.startsWith("claude-opus-5-5")) return {};
  if (model.startsWith("claude-sonnet-5-5")) return { thinking: { type: "between_tools" } };
  return { thinking: { type: "disabled" } };
}

async function callAnthropic(request: LLMRequest, model: string, signal?: AbortSignal): Promise<LLMResponse> {
  const client = getAnthropicClient();
  if (!client) {
    throw new Error("Anthropic API key not configured");
  }
  const requestOptions = signal ? { signal } : undefined;

  // Extract system message
  const systemMessage = request.messages.find((m) => m.role === "system")?.content || "";
  const userMessages = request.messages.filter((m) => m.role !== "system");
  
  // Claude Opus 5 / Sonnet 5: temperature/top_p/top_k return 400 error if non-default.
  // Thinking is ON by default and shares max_tokens budget (thinking + text).
  // For fast/JSON tasks, disable thinking to save tokens and avoid empty content.
  const isNewClaude = model.startsWith("claude-opus-5") || model.startsWith("claude-sonnet-5");
  const normalizedTask = normalizeTask(request.task);
  const shouldThink = REASONING_TASKS.has(normalizedTask);

  // For new Claude with thinking: max_tokens covers thinking + text, so double it.
  // For new Claude without thinking: use requested max_tokens as-is.
  let effectiveMaxTokens = request.maxTokens ?? 4000;
  if (isNewClaude && shouldThink) {
    effectiveMaxTokens = Math.max(effectiveMaxTokens * 2, 8000);
  }

  // Use streaming for heavy tasks to avoid Anthropic's 10-minute non-streaming limit.
  // Light tasks (fact_check, citation_verification, structural_editor, meta_analysis) use non-streaming.
  const heavyTasks = new Set(["analyst_brief", "auto_revision", "editorial_arbiter", "elenchus", "reader_v3", "strategic_analyst", "harvard_council"]);
  const useStreaming = heavyTasks.has(normalizedTask) && !request.tools?.length;

  // Tool calling support for Anthropic (different format from OpenAI)
  const anthropicTools = request.tools?.length
    ? request.tools.map(t => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters as any,
      }))
    : undefined;

  let content: string;
  let tokensInput: number;
  let tokensOutput: number;
  let toolCalls: ToolCall[] | undefined;
  let finishReason: string | undefined;

  if (useStreaming) {
    // Stream the response to avoid the 10-minute timeout error.
    // NOTE: stream creation is synchronous and never rejects — errors surface in
    // finalMessage(). Both must live inside withRetry, otherwise there is no retry.
    const finalMessage = await withRetry<Anthropic.Message>(
      async () => {
        const stream = client.messages.stream({
          model,
          max_tokens: effectiveMaxTokens,
          ...(isNewClaude ? {} : { temperature: request.temperature ?? 0.2 }),
          ...anthropicThinkingParam(model, isNewClaude, shouldThink),
          system: systemMessage,
          messages: userMessages.map((m) => ({
            role: m.role as "user" | "assistant",
            content: m.content,
          })),
        } as any, requestOptions);
        return await stream.finalMessage();
      },
      `Anthropic/${model} (stream)`
    );
    const textBlock = finalMessage.content.find((b: any) => b.type === "text") as { text?: string } | undefined;
    content = textBlock?.text ?? "";
    tokensInput = finalMessage.usage.input_tokens;
    tokensOutput = finalMessage.usage.output_tokens;
    finishReason = finalMessage.stop_reason ?? undefined;
    // Extract tool_use blocks
    const toolUseBlocks = finalMessage.content.filter((b: any) => b.type === "tool_use");
    if (toolUseBlocks.length > 0) {
      toolCalls = toolUseBlocks.map((b: any) => ({
        id: b.id,
        name: b.name,
        arguments: JSON.stringify(b.input || {}),
      }));
    }
  } else {
    const completion = await withRetry<Anthropic.Message>(
      () => client.messages.create({
        model,
        max_tokens: effectiveMaxTokens,
        ...(isNewClaude ? {} : { temperature: request.temperature ?? 0.2 }),
        ...anthropicThinkingParam(model, isNewClaude, shouldThink),
        system: systemMessage,
        messages: userMessages.map((m) => ({
          role: m.role as "user" | "assistant",
          content: m.content,
        })),
        ...(anthropicTools ? { tools: anthropicTools as any } : {}),
        ...(request.toolChoice === "required" ? { tool_choice: { type: "any" } as any } : {}),
        ...(request.toolChoice === "none" ? { tool_choice: { type: "none" } as any } : {}),
      } as any, requestOptions),
      `Anthropic/${model}`
    );
    const textBlock = completion.content.find((b) => b.type === "text") as { text?: string } | undefined;
    content = textBlock?.text ?? "";
    tokensInput = completion.usage.input_tokens;
    tokensOutput = completion.usage.output_tokens;
    finishReason = completion.stop_reason ?? undefined;
    // Extract tool_use blocks
    const toolUseBlocks = completion.content.filter((b: any) => b.type === "tool_use");
    if (toolUseBlocks.length > 0) {
      toolCalls = toolUseBlocks.map((b: any) => ({
        id: b.id,
        name: b.name,
        arguments: JSON.stringify(b.input || {}),
      }));
    }
  }

  if (!content.trim() && !toolCalls?.length) {
    throw new Error(`anthropic/${model} returned empty content (out_tokens=${tokensOutput})`);
  }
  if (request.jsonMode) {
    let directlyParseable = false;
    try { JSON.parse(content); directlyParseable = true; } catch { /* not directly parseable */ }
    if (!directlyParseable) {
      const repaired = attemptJsonRepair(content);
      if (repaired) {
        console.log(`🔧 anthropic/${model} JSON repaired in-place (len=${content.length}→${repaired.length})`);
        content = repaired;
      } else {
        throw new Error(`anthropic/${model} returned non-parseable JSON (jsonMode=true) — triggering failover`);
      }
    }
  }

  const anthroCost = calculateCost("anthropic", model, tokensInput, tokensOutput);
  recordMeteredSpend({
    provider: "anthropic", model, costUsd: anthroCost,
    tokensInput, tokensOutput, at: Date.now(), stream: false, burned: false, task: request.task,
  });
  return {
    content,
    provider: "anthropic",
    model,
    family: "anthropic",
    tokensInput,
    tokensOutput,
    costUsd: anthroCost,
    cached: false,
    toolCalls,
    finishReason: finishReason as any,
  };
}

/**
 * Build a fast hash-based cache key instead of full JSON.stringify
 */
export function buildCacheKey(request: LLMRequest): string {
  const hash = crypto.createHash('sha256');
  
  // CRITICAL FIX: Validate request.messages exists and is iterable
  if (!request.messages || !Array.isArray(request.messages)) {
    console.warn('[CACHE] Invalid messages format, using fallback key');
    return `fallback_${request.task || request.model || 'unknown'}_${request.temperature || 0.2}`;
  }
  
  hash.update(JSON.stringify(request.messages));
  hash.update(JSON.stringify([
    request.provider ?? null, request.model ?? null, request.producerFamily ?? null,
    request.maxCostUsd ?? null,
    // jury independence (measured live 2026-12-23): the three seats share
    // provider+task+messages and differ only by forceEndpoint/forceModel —
    // without these in the key, in-flight coalescing AND the persistent cache
    // collapse three independent jurors into a single model's repeated vote
    request.forceEndpoint ?? null, request.forceModel ?? null,
    request.disableThinking ?? null,
  ]));
  hash.update(String(request.temperature ?? 0.2));
  hash.update(String(request.jsonMode ?? false));
  hash.update(String(request.maxTokens ?? 4000));
  hash.update(String(request.task ?? ''));
  if (request.tools?.length) {
    hash.update(JSON.stringify(request.tools.map(t => [t.name, t.parameters])));
    hash.update(String(request.toolChoice ?? 'auto'));
  }
  return hash.digest('hex').slice(0, 32);
}

/**
 * Run a provider call under a hard deadline. Unlike a bare Promise.race, the
 * AbortController is passed down to the SDK so the HTTP request is actually
 * cancelled — otherwise the provider keeps generating (and billing) tokens for
 * a response nobody will read, and the socket stays open for minutes.
 */
async function withTimeout<T>(
  factory: (signal: AbortSignal) => Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  return withExecutionDeadline(ms, label, () => factory(getExecutionSignal()!));
}

/**
 * Tolerant JSON parseability check — mirrors the strategies in agent/json-utils
 * (direct parse → markdown-fence strip → first-brace extraction → truncation
 * repair) so that repairable (e.g. length-truncated) payloads still count as
 * valid and DON'T trigger an unnecessary cross-provider failover. Kept inline
 * here to avoid a lib/llm → lib/agent dependency.
 */
function isParseableJson(raw: string): boolean {
  if (!raw || typeof raw !== "string") return false;
  const tryParse = (s: string): boolean => {
    try { JSON.parse(s); return true; } catch { return false; }
  };
  if (tryParse(raw)) return true;

  // Strip markdown fences + extract the outermost {...} or [...] envelope.
  let s = raw.trim();
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  s = s.replace(/^```(?:json|JSON)?\s*\n?/, "").replace(/\n?```\s*$/, "");
  const firstObj = s.indexOf("{");
  const firstArr = s.indexOf("[");
  const start = firstArr !== -1 && (firstObj === -1 || firstArr < firstObj) ? firstArr : firstObj;
  const lastObj = s.lastIndexOf("}");
  const lastArr = s.lastIndexOf("]");
  const end = Math.max(lastObj, lastArr);
  if (start === -1) return false;
  if (end > start && tryParse(s.slice(start, end + 1))) return true;

  // Best-effort truncation repair: close any unterminated string / brackets.
  let body = s.slice(start);
  body = body.replace(/,\s*([}\]])/g, "$1");
  let inString = false, escape = false, braces = 0, brackets = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (escape) { escape = false; continue; }
    if (ch === "\\") { escape = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === "{") braces++; else if (ch === "}") braces--;
    else if (ch === "[") brackets++; else if (ch === "]") brackets--;
  }
  if (inString) body += '"';
  while (brackets-- > 0) body += "]";
  while (braces-- > 0) body += "}";
  return tryParse(body);
}

/**
 * Attempt to repair slightly malformed JSON returned by an LLM.
 * Strategies (in order):
 *   1. Strip markdown fences (```json ... ```)
 *   2. Extract the outermost { ... } or [ ... ] envelope
 *   3. Remove trailing commas before closing brackets
 *   4. Close unterminated strings and brackets
 * Returns the repaired JSON string if successful, or null if unrepairable.
 */
function attemptJsonRepair(raw: string): string | null {
  if (!raw || typeof raw !== "string") return null;

  // If it already parses, return as-is
  try { JSON.parse(raw); return raw; } catch { /* continue */ }

  let s = raw.trim();
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);

  // Strip markdown fences
  s = s.replace(/^```(?:json|JSON)?\s*\n?/, "").replace(/\n?```\s*$/, "");

  // Extract the outermost JSON envelope
  const firstObj = s.indexOf("{");
  const firstArr = s.indexOf("[");
  const start = firstArr !== -1 && (firstObj === -1 || firstArr < firstObj) ? firstArr : firstObj;
  const lastObj = s.lastIndexOf("}");
  const lastArr = s.lastIndexOf("]");
  const end = Math.max(lastObj, lastArr);
  if (start === -1) return null;
  // If no closing bracket found (truncated response), take everything from start to end of string
  const bodyEnd = end > start ? end + 1 : s.length;
  let body = s.slice(start, bodyEnd);

  // Remove trailing commas before closing brackets
  body = body.replace(/,\s*([}\]])/g, "$1");

  // Try to parse after each repair step
  try { JSON.parse(body); return body; } catch { /* continue */ }

  // Close unterminated strings and brackets
  let inString = false, escape = false, braces = 0, brackets = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (escape) { escape = false; continue; }
    if (ch === "\\") { escape = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === "{") braces++; else if (ch === "}") braces--;
    else if (ch === "[") brackets++; else if (ch === "]") brackets--;
  }
  if (inString) body += '"';
  while (brackets-- > 0) body += "]";
  while (braces-- > 0) body += "}";

  try { JSON.parse(body); return body; } catch { /* continue */ }

  // Last resort: try to fix common LLM JSON issues
  // Remove control characters (newlines inside strings)
  let cleaned = body.replace(/[\x00-\x1f]/g, (ch) => {
    if (ch === '\n' || ch === '\r' || ch === '\t') return ch;
    return '';
  });
  try { JSON.parse(cleaned); return cleaned; } catch { /* give up */ }

  return null;
}

/**
 * Unified LLM call — task-based routing, cross-family fallback, per-provider
 * configurable timeouts, circuit breaker.
 *
 * Fallback order: primary provider (from task or explicit override) → the
 * two families in CROSS_FAMILY_FALLBACK order. DeepSeek and GLM fall back to
 * each other FIRST; OpenAI/Anthropic are last resort so a single vendor
 * outage never halts publication.
 */
/** Identical in-flight requests share one provider round-trip (see callLLM).
 *  Scoped callers coalesce only within their own AbortSignal — two jobs with
 *  different leases must never share a request either can't abort. */
const IN_FLIGHT_LLM = new Map<string, Promise<LLMResponse>>();
const SCOPED_IN_FLIGHT_LLM = new WeakMap<AbortSignal, Map<string, Promise<LLMResponse>>>();

export class LLMCostLimitError extends Error {}

/**
 * Thrown when the analyst's pinned producer cannot serve and failover is
 * forbidden. v12 audit finding: after DeepSeek's 402 mid-run, analyst_brief
 * silently fell back to kimi-k3 — the SAME family as the final judge
 * (kimi-k3.1-pro) — so 13 producer passes were judged by their own family.
 * Auto-confirmation invalidated the run's trust score. Independence is not
 * a preference but a validation precondition: a dead producer must HALT the
 * run as `producer_unavailable`, never degrade into self-judgment.
 */
export class ProducerUnavailableError extends Error {
  readonly code = 'producer_unavailable';
  constructor(message: string) {
    super(message);
    this.name = 'ProducerUnavailableError';
  }
}

/** The pinned producer's content filter refused the generation even after
 *  the single trimmed-corpus retry (directive 2026-12-21). Fatal for the
 *  run — never a producer swap, independence is not negotiable. Carries the
 *  sources removed for the retry so the report can list them. */
export class ProducerRefusedError extends Error {
  readonly code = 'producer_refused';
  readonly removedSources: Array<{ id?: string; title?: string }>;
  constructor(message: string, removedSources: Array<{ id?: string; title?: string }> = []) {
    super(message);
    this.name = 'ProducerRefusedError';
    this.removedSources = removedSources;
  }
}

/** Tasks whose output is judged downstream by a pinned final judge. For these,
 *  cross-provider failover is forbidden: independence constraints are defined
 *  against the PRIMARY assignment, and any fallback can silently re-enter the
 *  judge's family (exactly what happened in v12). */
/** Google-pinned verifier tasks (directive 2026-12-21) — no failover, ever:
 *  google's fallback chain leads to the producer family or the empty-content
 *  freepool; a dead google stops these tasks cleanly instead. */
export const GOOGLE_PINNED_TASKS: ReadonlySet<string> = new Set([
  'fact_check', 'elenchus', 'harvard_council',
]);

export const PRODUCER_PINNED_TASKS: ReadonlySet<string> = new Set([
  'analyst_brief',
  'strategic_analyst',
]);

/**
 * In-flight request coalescing on top of the persistent Redis cache:
 * two concurrent calls with identical (messages, params, task) bill twice on
 * a cache miss — the second caller now awaits the first's promise instead.
 * Tool-calling turns are excluded (stateful, like the cache rule below).
 */
export async function callLLM(request: LLMRequest): Promise<LLMResponse> {
  assertExecutionActive();
  if (request.maxCostUsd !== undefined && (!Number.isFinite(request.maxCostUsd) || request.maxCostUsd <= 0)) {
    throw new LLMCostLimitError('Invalid per-call cost cap');
  }
  const cacheable = request.enableCache !== false && !request.tools?.length;
  if (!cacheable) return callLLMCore(request);
  // Replay: never coalesce. The cassette resolves in a microtask, but a
  // same-tick duplicate would still see the in-flight entry and consume NO
  // cassette entry — while record wrote one for it. Every replayed call must
  // consume exactly one entry, in issue order.
  if (getLlmCassetteMode() === 'replay') return callLLMCore(request);
  const cacheKey = buildCacheKey(request);
  const signal = getExecutionSignal();
  let map = IN_FLIGHT_LLM;
  if (signal) {
    map = SCOPED_IN_FLIGHT_LLM.get(signal) ?? new Map();
    SCOPED_IN_FLIGHT_LLM.set(signal, map);
  }
  const inFlight = map.get(cacheKey);
  if (inFlight) {
    console.log(`[LLM] coalesced in-flight duplicate [${request.task ?? request.model ?? "call"}]`);
    const shared = await inFlight;
    // Coalesced callers share ONE billed request — reporting the original
    // costUsd double-counts spend in every downstream addCost (audit finding).
    const res = { ...shared, cached: true, costUsd: 0 };
    // Record-mode: the coalesced call still counts as an issued request —
    // replay resolves instantly so the duplicate is NOT coalesced there and
    // consumes its own FIFO entry. Record the shared response so call counts
    // stay 1:1 between record and replay.
    if (getLlmCassetteMode() === 'record') recordLlmCassette(request, cacheKey, res);
    return res;
  }
  const run = callLLMCore(request).finally(() => {
    if (map.get(cacheKey) === run) map.delete(cacheKey);
  });
  map.set(cacheKey, run);
  return run;
}

/**
 * Cassette boundary (see lib/llm/cassette.ts): replay serves the recorded
 * response and never touches a provider; record passes through and appends.
 */
async function callLLMCore(request: LLMRequest): Promise<LLMResponse> {
  const mode = getLlmCassetteMode();
  if (mode === 'replay' && !isCassetteLiveTask(request.task)) {
    return replayLlmCassette<LLMResponse>(request, buildCacheKey(request));
  }
  const cassetteStart = mode === 'record' ? Date.now() : 0;
  try {
    const response = await callLLMProvider(request);
    if (mode === 'record') recordLlmCassette(request, buildCacheKey(request), response, undefined, Date.now() - cassetteStart);
    return response;
  } catch (err) {
    if (mode === 'record') recordLlmCassette(request, buildCacheKey(request), undefined, err, Date.now() - cassetteStart);
    throw err;
  }
}

async function callLLMProvider(request: LLMRequest): Promise<LLMResponse> {
  // Fail-closed cost cap: refuse before spending when a capped scope is full.
  assertCostScopesWithinCap();
  const startTime = Date.now();
  const task = normalizeTask(request.task);
  const primaryProvider = resolvePrimaryProvider(request);
  const primaryFamily = PROVIDER_FAMILY[primaryProvider];
  // Claude §2: an explicit provider+model pair is a deliberate pin (the
  // agentic forecasters run GLM-5.2/Kimi-K3.1-Pro/DeepSeek-V4-Pro regardless
  // of the task's default assignment). provider alone still resolves via
  // TASK_ASSIGNMENT.
  const model = (request.provider && request.model)
    ? request.model
    : resolveModelForTask(primaryProvider, task);

  // Check cache first if enabled. Tool-calling turns are stateful (the model's
  // tool_calls depend on the conversation so far and must be executed once) —
  // never serve them from cache.
  const cacheable = request.enableCache !== false && !request.tools?.length;
  const cacheKey = cacheable ? buildCacheKey(request) : null;
  if (cacheKey) {
    try {
      // Model-agnostic cache slot: the request hash already captures task/
      // params; the SERVED model is an availability detail. Keying by the
      // primary resolved model meant a fallback-served response was stored
      // under the fallback model and NEVER hit on the next identical call
      // (audit finding — permanent cache misses during provider outages).
      const cached = await getCachedLLMResponse(cacheKey, '__served__');
      if (cached) {
        // A cache hit spent nothing — reporting the original call's costUsd
        // made cache hits count as fresh spend and could exhaust budgets
        // (audit finding). Tokens are likewise not re-consumed.
        const hit = { ...cached, cached: true, costUsd: 0, family: cached.family ?? PROVIDER_FAMILY[cached.provider as LLMProvider] };
        // A record-mode cache hit must still land in the cassette: replay
        // consults the cassette for EVERY call, so an unrecorded cache hit
        // becomes a CassetteMissError downstream (and shifts FIFO order for
        // every other same-key call). Record the response the pipeline saw.
        if (getLlmCassetteMode() === 'record') recordLlmCassette(request, cacheKey, hit);
        return hit;
      }
    } catch {
      // Cache miss or error — proceed to LLM call
    }
  }

  // Build fallback chain: primary provider, then cross-family order, deduped,
  // skipping providers with no client configured or an open circuit.
  const orderedProviders: LLMProvider[] = [];
  if (isFreeRun()) {
    // Zero-cost rehearsal: every call routes to the free-tier cascade.
    // Fail closed — no free key configured must NOT silently fall back to a
    // paid provider.
    if (!getClientForProvider('freepool')) {
      throw new Error('NOMOSX_FREE_RUN is set but no free-tier LLM key is configured (GROQ_API_KEY/CEREBRAS_API_KEY/NVIDIA_API_KEY/OPENROUTER_API_KEY/MISTRAL_API_KEY)');
    }
    // NOMOSX_FREE_RUN_GLM=1 keeps the cheap GLM workhorse (glm-4.5-air) in
    // front of the free cascade — near-zero cost, much better instruction-
    // following/JSON discipline than the free models. Freepool stays the
    // fail-safe behind it.
    if (process.env.NOMOSX_FREE_RUN_GLM === '1' && getClientForProvider('glm') && !await isCircuitOpen('glm')) {
      orderedProviders.push('glm');
    }
    orderedProviders.push('freepool');
  } else {
    // Skip a primary with no configured client (e.g. MOONSHOT_API_KEY missing
    // in this env) — go straight to fallbacks instead of wasting a throw.
    if (getClientForProvider(primaryProvider) && !await isCircuitOpen(primaryProvider)) {
      orderedProviders.push(primaryProvider);
    }
    for (const family of CROSS_FAMILY_FALLBACK[primaryFamily]) {
      const p = FAMILY_PROVIDER[family];
      // Diet regime (directive 2026-12-18): kimi is reserved for final_judge
      // ONLY — it must never serve any other role, including as a fallback.
      // v12 burned the moonshot recharge on 222 editor_in_chief + fallback
      // analyst calls; the final judge is a handful of calls per run.
      if (p === 'kimi' && normalizeTask(request.task) !== 'final_judge' && normalizeTask(request.task) !== 'fact_check') continue;
      if (!orderedProviders.includes(p) && getClientForProvider(p) && !await isCircuitOpen(p)) {
        orderedProviders.push(p);
      }
    }
    // Explicit freepool policy: callers that asked for the $0 cascade must
    // not silently spill into paid providers — CROSS_FAMILY_FALLBACK
    // ['freepool'] = [kimi, glm, openapi…] used to do exactly that (audit
    // finding). Set NOMOSX_FREEPOOL_ALLOW_PAID=1 to opt back in.
    if (primaryProvider === 'freepool' && process.env.NOMOSX_FREEPOOL_ALLOW_PAID !== '1') {
      orderedProviders.length = 0;
      orderedProviders.push('freepool');
    }
    // If all circuits open, still try primary (half-open retry)
    if (orderedProviders.length === 0) orderedProviders.push(primaryProvider);
  }

  // PRODUCER PIN: analyst-class tasks never fail over. v12 audit — deepseek's
  // mid-run 402 silently rerouted analyst_brief to kimi-k3, the final judge's
  // own family, and 13 producer passes were self-judged. Independence is a
  // validation precondition: a dead producer halts as producer_unavailable.
  if (PRODUCER_PINNED_TASKS.has(normalizeTask(request.task))) {
    if (orderedProviders[0] !== primaryProvider || orderedProviders.length !== 1) {
      orderedProviders.length = 0;
      orderedProviders.push(primaryProvider);
    }
  }

  // GOOGLE-ONLY PIN (directive 2026-12-21): fact_check, elenchus and
  // harvard_council verify the producer's output. google's chain falls to
  // glm — the PRODUCER family, i.e. self-judgment — or freepool, which the
  // v8 evidence showed empty-contenting every verdict. If google dies
  // mid-run these tasks stop cleanly (the verification gates fail closed on
  // the missing verdicts downstream); they never fail over.
  if (GOOGLE_PINNED_TASKS.has(normalizeTask(request.task)) && primaryProvider === 'google') {
    if (orderedProviders.length !== 1 || orderedProviders[0] !== 'google') {
      orderedProviders.length = 0;
      orderedProviders.push('google');
    }
  }

  // Verification independence must survive FAILOVER, not just primary
  // selection: resolvePrimaryProvider picks the opposite family, but the
  // cross-family fallback chain can still contain the producer's own family —
  // in degraded conditions a model ends up verifying its own output
  // (auto-confirmation, audit finding). Strip it; never empty the chain.
  {
    const vTask = normalizeTask(request.task);
    const filtered = applyJudgeIndependence(vTask, request.producerFamily, orderedProviders);
    if (filtered.length !== orderedProviders.length) {
      console.warn(`[LLM] ${vTask}: producer family excluded from judge chain → ${filtered.join(' > ')}`);
      orderedProviders.length = 0;
      orderedProviders.push(...filtered);
    }
  }

  // ── J: CAPABILITY-AWARE FAILOVER (DVARA pattern) ──
  // Filter the fallback chain by what the request actually needs.
  // If the request uses tools, only keep tool_calling-capable providers.
  // If jsonMode, only keep structured_output-capable providers.
  {
    const requiredCaps: LLMCapability[] = [];
    if (request.tools && request.tools.length > 0) requiredCaps.push('tool_calling');
    if (request.jsonMode) requiredCaps.push('structured_output');
    if (requiredCaps.length > 0) {
      const filtered = filterByCapability(orderedProviders as unknown as string[], requiredCaps) as unknown as LLMProvider[];
      // Only use filtered list if it's non-empty (otherwise keep original — better to try than to give up)
      if (filtered.length > 0) {
        // Ensure primary is still included if it was filtered out (it's the primary, we trust it)
        if (!filtered.includes(primaryProvider) && orderedProviders.includes(primaryProvider)) {
          filtered.unshift(primaryProvider);
        }
        orderedProviders.length = 0;
        orderedProviders.push(...filtered);
      }
    }
  }

  let lastError: Error | null = null;

  for (const provider of orderedProviders) {
    assertExecutionActive();
    // The explicit provider+model pin applies ONLY to the requested provider —
    // fallback providers must resolve their own task model, never inherit a
    // foreign model id (e.g. claude-sonnet-5-5 sent to glm would 400).
    const fallbackModel = (provider === primaryProvider && request.provider && request.model)
      ? request.model
      : resolveModelForTask(provider, task);
    // Run-contract enforcement (directive 2026-12-21): EVERY provider attempt —
    // primary, fallback, caller-explicit — is checked before the network. A
    // violation throws LLMContractViolationError, terminal by construction
    // (it is a configuration bug, never a transient failure).
    assertLlmRunContract(task, provider, fallbackModel);
    const timeoutMs = getCallTimeout(provider, task, request.timeoutMs);

    try {
      let response: LLMResponse;
      if (provider === "anthropic") {
        response = await withTimeout(
          (signal) => callAnthropic(request, fallbackModel, signal),
          timeoutMs,
          `Anthropic/${fallbackModel}`,
        );
      } else if (provider === "freepool") {
        response = await withTimeout(
          (signal) => callFreepool(request, signal),
          timeoutMs,
          `freepool`,
        );
      } else {
        const client = getClientForProvider(provider) as OpenAI | null;
        if (!client) throw new Error(`${provider} client not configured`);
        response = await withTimeout(
          (signal) => callOpenAICompatible(provider, client, fallbackModel, request, signal),
          timeoutMs,
          `${provider}/${fallbackModel}`,
        );
      }

      // Robustness: when the caller asked for JSON, verify the payload is
      // directly parseable by JSON.parse(). Reasoning models sometimes wrap
      // JSON in markdown fences, truncate it, or emit prose. Try to repair
      // in-place first — saves a costly cross-provider failover when the
      // response is just slightly malformed.
      if (request.jsonMode) {
        let directlyParseable = false;
        try { JSON.parse(response.content); directlyParseable = true; } catch { /* not directly parseable */ }

        if (!directlyParseable) {
          const repaired = attemptJsonRepair(response.content);
          if (repaired) {
            console.log(`🔧 ${provider}/${response.model} JSON repaired in-place (len=${response.content.length}→${repaired.length})`);
            response.content = repaired;
          } else {
            // Diagnostic excerpt: without it a 34k-char failure is
            // undiagnosable — finish_reason distinguishes truncation
            // (raise maxTokens) from malformed structure (provider issue).
            const head = response.content.slice(0, 160).replace(/\s+/g, ' ');
            const tail = response.content.slice(-160).replace(/\s+/g, ' ');
            throw new Error(
              `${provider}/${response.model} returned unparseable JSON (len=${response.content.length}, finish=${response.finishReason ?? 'unknown'}, out=${response.tokensOutput}tok) — head: "${head}" … tail: "${tail}"`
            );
          }
        }
      }

      // F-B12: Per-call cost budget enforcement
      if (request.maxCostUsd !== undefined && response.costUsd > request.maxCostUsd) {
        throw new LLMCostLimitError(
          `${provider}/${response.model} exceeded per-call cost cap: $${response.costUsd.toFixed(4)} > $${request.maxCostUsd} (in=${response.tokensInput}, out=${response.tokensOutput})`
        );
      }

      await recordProviderSuccess(provider);

      const duration = Date.now() - startTime;
      const cacheNote = response.cachedInputTokens ? ` (${response.cachedInputTokens} cache-hit)` : "";
      console.log(
        `✅ ${provider}/${response.model} [${task}] | ${duration}ms | ${response.tokensInput}+${response.tokensOutput} tok${cacheNote} | $${response.costUsd.toFixed(4)}`
      );

      // Observability: generation span under the active trace context
      // (no-op unless ENABLE_LANGFUSE and inside a traced run). Legacy
      // runId path kept for callers that set it explicitly.
      if (getTraceContext()) {
        traceLLMGeneration(request, response, task, Date.now() - startTime);
      } else if (request.runId) {
        traceLLMCall(request, response, request.runId, request.traceName || task, undefined, Date.now() - startTime);
      }

      // Cache successful response (fire-and-forget)
      if (cacheKey) {
        cacheLLMResponse(cacheKey, '__served__', response).catch(() => {});
      }

      persistCostLog(request, response, task, duration);
      return response;
    } catch (error) {
      assertExecutionActive();
      if (error instanceof LLMCostLimitError) throw error;
      lastError = error as Error;
      await recordProviderFailure(provider, error as Error);
      console.error(`❌ ${provider} failed for task "${task}": ${(error as Error).message}`);

      Sentry.captureException(error, {
        tags: { provider, model: fallbackModel, task },
        contexts: { llm: { provider, task, temperature: request.temperature, jsonMode: request.jsonMode } },
      });

      continue;
    }
  }

  // All providers failed — but if the last failure is only free-tier quota
  // pacing with a short cooldown ("quota-cooled (groq(+3m))"), waiting the
  // window out is far cheaper than failing the task (a failed analyst call
  // = a lost pipeline item). One wait+retry, bounded to 5min.
  const coolMatch = /quota-cooled[^)]*\+(\d+)m/.exec(lastError?.message ?? "");
  if (coolMatch && Number(coolMatch[1]) <= 5 && orderedProviders.includes("freepool")) {
    const waitMin = Number(coolMatch[1]) + 1;
    console.warn(`[LLM] ${task}: free-tier quota cooling — waiting ${waitMin}min then one retry`);
    await new Promise(resolve => setTimeout(resolve, waitMin * 60_000));
    assertExecutionActive();
    try {
      const response = await withTimeout(
        (signal) => callFreepool(request, signal),
        getCallTimeout("freepool", task),
        `freepool`,
      );
      await recordProviderSuccess("freepool");
      console.log(`✅ freepool [${task}] quota-window retry succeeded | $${response.costUsd.toFixed(4)}`);
      persistCostLog(request, response, task, Date.now() - startTime);
      if (getTraceContext()) traceLLMGeneration(request, response, task, Date.now() - startTime);
      return response;
    } catch (retryErr) {
      lastError = retryErr as Error;
    }
  }

  // Producer-pinned tasks surface as a typed halt, not a generic failure —
  // the pipeline must stop as producer_unavailable rather than degrade into
  // self-judgment (v12 audit: kimi-produced passes judged by kimi).
  if (PRODUCER_PINNED_TASKS.has(task)) {
    const halt = `producer_unavailable: ${primaryProvider} cannot serve ${task} — ${lastError?.message?.slice(0, 200) ?? 'unknown'}. Analyst failover is forbidden: independence is a validation precondition.`;
    console.error(`🛑 ${halt}`);
    throw new ProducerUnavailableError(halt);
  }

  const errorMsg = `All LLM providers failed for task "${task}". Last error: ${lastError?.message}`;
  Sentry.captureMessage(errorMsg, "error");
  throw new Error(errorMsg);
}

// ============================================================================
// K15: C3PO — Cost-Controlled Cascaded Prediction Optimization
// arXiv 2026 — "Optimized Large Language Model Cascades with Probabilistic
// Cost Constraints for Reasoning"
// ============================================================================
//
// C3PO uses cascaded inference: small, cheap models handle easy queries, and
// only the hardest examples are escalated to more powerful models. It uses
// conformal prediction to bound the probability that inference cost exceeds a
// user-specified budget, with theoretical guarantees on both cost control and
// generalization error.
//
// Cascade architecture:
//   1. Try the cheap model first (DeepSeek Flash / GLM Flash)
//   2. Assess confidence of the cheap model's output
//   3. If confidence < threshold, escalate to the powerful model (DeepSeek Reasoner)
//   4. The threshold is calibrated using conformal prediction to meet the budget
//
// Result (paper): SOTA across GSM8K, MATH-500, BigBench-Hard, AIME — outperforms
// strong LLM cascading baselines in both accuracy and cost-efficiency.

export interface C3POCascadeConfig {
  /** Cheap model provider (tries first) */
  cheapProvider: LLMProvider;
  /** Expensive model provider (escalation) */
  expensiveProvider: LLMProvider;
  /** Confidence threshold for escalation (calibrated by conformal prediction) */
  escalationThreshold: number;
  /** Budget cap in USD for the cascade */
  budgetCapUsd: number;
  /** Target probability of exceeding budget (conformal prediction parameter) */
  budgetExceedProbability: number; // e.g., 0.1 = 10% chance of exceeding budget
  /** Calibration data: (confidence, correct) pairs from past runs */
  calibrationData: Array<{ confidence: number; correct: boolean }>;
  /** Whether to use conformal prediction for threshold calibration */
  useConformalCalibration: boolean;
}

export const DEFAULT_C3PO_CONFIG: C3POCascadeConfig = {
  cheapProvider: 'deepseek',
  expensiveProvider: 'deepseek',
  escalationThreshold: 0.7,
  budgetCapUsd: 0.50,
  budgetExceedProbability: 0.1,
  calibrationData: [],
  useConformalCalibration: true,
};

/**
 * Calibrate the escalation threshold using conformal prediction.
 *
 * Given calibration data (confidence, correct) pairs and a target budget
 * exceed probability α, compute the threshold τ such that:
 *   P(cost > budget) ≤ α
 *
 * The conformal prediction approach: sort calibration confidences, find the
 * (1-α) quantile. Below this threshold, the cheap model is reliable enough.
 */
export function calibrateEscalationThreshold(
  calibrationData: Array<{ confidence: number; correct: boolean }>,
  alpha: number = 0.1,
): number {
  if (calibrationData.length === 0) return 0.7; // Default threshold

  // Sort by confidence
  const sorted = [...calibrationData].sort((a, b) => a.confidence - b.confidence);

  // Find the (1-α) quantile of confidences where the model was correct
  const correct = sorted.filter(d => d.correct);
  if (correct.length === 0) return 0.9; // No correct predictions — high threshold

  const quantileIndex = Math.floor((1 - alpha) * correct.length);
  const threshold = correct[Math.min(quantileIndex, correct.length - 1)].confidence;

  // Clamp to reasonable range
  return Math.max(0.3, Math.min(0.95, threshold));
}

/**
 * Assess the confidence of an LLM response.
 * Uses a combination of:
 *   - Token-level entropy (if available)
 *   - Response length (longer = more confident for reasoning tasks)
 *   - Presence of hedging language (less confident)
 *   - Presence of citations (more confident for analysis tasks)
 */
export function assessResponseConfidence(response: LLMResponse): number {
  let confidence = 0.5; // Base confidence

  // Length: longer responses are generally more confident for analysis
  const lengthScore = Math.min(1, response.content.length / 2000);
  confidence += lengthScore * 0.15;

  // Hedging language: reduces confidence
  const hedgingWords = /\b(may|might|possibly|perhaps|likely|uncertain|unclear|unknown|uncertain)\b/gi;
  const hedgingCount = (response.content.match(hedgingWords) || []).length;
  const hedgingPenalty = Math.min(0.2, hedgingCount * 0.02);
  confidence -= hedgingPenalty;

  // Citations: increases confidence for analysis tasks
  const citationCount = (response.content.match(/\[SRC-\d+\]/g) || []).length;
  const citationBonus = Math.min(0.15, citationCount * 0.01);
  confidence += citationBonus;

  // Definitive language: increases confidence
  const definitiveWords = /\b(therefore|thus|consequently|clearly|demonstrably|evidently|established)\b/gi;
  const definitiveCount = (response.content.match(definitiveWords) || []).length;
  const definitiveBonus = Math.min(0.1, definitiveCount * 0.02);
  confidence += definitiveBonus;

  // Cost: very cheap responses might be too short (less confident)
  if (response.costUsd < 0.001) confidence -= 0.05;

  return Math.max(0, Math.min(1, confidence));
}

/**
 * Run a C3PO cascade: try the cheap model first, escalate if confidence is low.
 *
 * @param request The LLM request
 * @param config C3PO cascade configuration
 * @returns The LLM response (from cheap or expensive model) with cascade metadata
 */
export async function callLLMWithCascade(
  request: LLMRequest,
  config: C3POCascadeConfig = DEFAULT_C3PO_CONFIG,
): Promise<LLMResponse & { cascadeEscalated: boolean; cheapConfidence: number }> {
  // Calibrate threshold if conformal prediction is enabled
  let threshold = config.escalationThreshold;
  if (config.useConformalCalibration && config.calibrationData.length > 0) {
    threshold = calibrateEscalationThreshold(config.calibrationData, config.budgetExceedProbability);
  }

  // Step 1: Try the cheap model
  const cheapRequest: LLMRequest = {
    ...request,
    provider: config.cheapProvider,
    maxCostUsd: config.budgetCapUsd * 0.3, // Cheap model gets 30% of budget
  };

  try {
    const cheapResponse = await callLLM(cheapRequest);
    const confidence = assessResponseConfidence(cheapResponse);

    // Step 2: Check if confidence is high enough
    if (confidence >= threshold) {
      return {
        ...cheapResponse,
        cascadeEscalated: false,
        cheapConfidence: confidence,
      };
    }

    console.log(`[C3PO] Cheap model confidence ${confidence.toFixed(2)} < threshold ${threshold.toFixed(2)} — escalating to ${config.expensiveProvider}`);

    // Step 3: Escalate to the expensive model
    const expensiveRequest: LLMRequest = {
      ...request,
      provider: config.expensiveProvider,
      maxCostUsd: config.budgetCapUsd,
    };

    const expensiveResponse = await callLLM(expensiveRequest);

    return {
      ...expensiveResponse,
      cascadeEscalated: true,
      cheapConfidence: confidence,
    };
  } catch (err) {
    // If cheap model fails, directly use expensive model
    console.warn(`[C3PO] Cheap model failed, escalating directly:`, err);
    const expensiveResponse = await callLLM({
      ...request,
      provider: config.expensiveProvider,
      maxCostUsd: config.budgetCapUsd,
    });

    return {
      ...expensiveResponse,
      cascadeEscalated: true,
      cheapConfidence: 0,
    };
  }
}

/**
 * Streaming LLM call — task-based routing across any OpenAI-compatible provider
 * (DeepSeek, GLM, OpenAI). Anthropic streaming is not implemented; if the
 * resolved provider is Anthropic, falls back to OpenAI for the stream.
 */
export async function streamLLM(
  request: LLMRequest,
  onChunk: (chunk: string) => void
): Promise<LLMResponse> {
  assertCostScopesWithinCap();
  const task = normalizeTask(request.task);

  // Cassette boundary — same contract as callLLMCore: replay serves the
  // recorded response and emits it as a single chunk (the freepool path
  // below already emulates streams that way); record captures the assembled
  // response or the provider error. A stream and a buffered call with the
  // same request share the cache key — the semantic response is identical.
  const cassetteMode = getLlmCassetteMode();
  const cassetteKey = cassetteMode !== 'live' ? buildCacheKey(request) : '';
  if (cassetteMode === 'replay' && !isCassetteLiveTask(request.task)) {
    const response = replayLlmCassette<LLMResponse>(request, cassetteKey);
    onChunk(response.content);
    return response;
  }

  let provider = resolvePrimaryProvider(request);

  // Zero-cost rehearsal: never open a paid stream — emulate via the freepool
  // cascade with a single chunk.
  if (isFreeRun()) {
    const response = await callLLM(request);
    onChunk(response.content);
    return response;
  }

  // Freepool endpoints are used non-streaming — emulate the stream with a
  // single chunk so callers still get their content.
  if (provider === "freepool") {
    const response = await callLLM(request);
    onChunk(response.content);
    return response;
  }

  if (provider === "anthropic") {
    // Native Claude path — the old reroute sent anthropic streams to OpenAI
    // (dead key in prod → 401 storms; Claude streaming never actually used
    // Claude). callAnthropic streams internally for heavy tasks to stay under
    // the 10-minute non-streaming limit; emit the final content as a single
    // chunk like the freepool path.
    const response = await callAnthropic(request, resolveModelForTask("anthropic", task));
    onChunk(response.content);
    return response;
  }

  const client = getClientForProvider(provider) as OpenAI | null;
  if (!client) {
    throw new Error(`Streaming provider "${provider}" not configured`);
  }
  const model = resolveModelForTask(provider, task);

  // Kimi K3: temperature is fixed at 1.0 and must not be passed explicitly.
  // OpenAI gpt-5+/gpt-6+: only supports temperature=1 (default), must not be passed explicitly.
  const streamIsOpenAINewModel = provider === "openai" && (model.startsWith("gpt-5") || model.startsWith("gpt-6"));
  const shouldSendTemp = provider !== "kimi" && !streamIsOpenAINewModel;
  const streamTemperature = request.temperature ?? 0.2;

  const streamMaxTokens = request.maxTokens ?? 4000;
  const streamNeedsCompletionTokens = provider === "openai" && (model.startsWith("gpt-5") || model.startsWith("gpt-6"));
  const streamStart = Date.now();

  try {
    // Deadline + cancellation: previously the stream had NO timeout and NO
    // abort wiring — a hung provider blocked forever, unkillable by the
    // execution scope, and burned wall-clock past the run deadline.
    const signal = getExecutionSignal();
    const timeoutMs = getCallTimeout(provider, task, request.timeoutMs);
    const fullContent = await withTimeout(
      async (deadlineSignal) => {
        const effectiveSignal = signal
          ? AbortSignal.any([signal, deadlineSignal])
          : deadlineSignal;
        const s = await client.chat.completions.create({
          model,
          messages: request.messages as any,
          ...(shouldSendTemp ? { temperature: streamTemperature } : {}),
          ...(streamNeedsCompletionTokens
            ? { max_completion_tokens: streamMaxTokens }
            : { max_tokens: streamMaxTokens }),
          stream: true,
          ...(effectiveSignal ? { signal: effectiveSignal } : {}),
        } as any) as unknown as AsyncIterable<{ choices: Array<{ delta?: { content?: string } }> }>;

        let content = "";
        for await (const chunk of s) {
          const delta = chunk.choices[0]?.delta?.content || "";
          if (delta) {
            content += delta;
            onChunk(delta);
          }
        }
        return content;
      },
      timeoutMs,
      `stream ${provider}/${model}`,
    );

    // jsonMode contract parity with callLLM: streamed JSON must parse (or
    // be repairable) — previously request.jsonMode was silently ignored
    // on this path, letting malformed JSON reach callers unvalidated.
    let finalContent = fullContent;
    if (request.jsonMode) {
      let parseable = false;
      try { JSON.parse(fullContent); parseable = true; } catch { /* repair below */ }
      if (!parseable) {
        const repaired = attemptJsonRepair(fullContent);
        if (repaired) {
          console.log(`🔧 stream ${provider}/${model} JSON repaired in-place`);
          finalContent = repaired;
        } else {
          throw new Error(
            `stream ${provider}/${model} returned unparseable JSON (len=${fullContent.length})`
          );
        }
      }
    }

    // P0-FIX: Estimate tokens from actual content length (~4 chars/token for English)
    const tokensInput = Math.ceil(
      request.messages.reduce((sum, m) => sum + m.content.length, 0) / 4
    );
    const tokensOutput = Math.ceil(fullContent.length / 4);

    const streamCost = calculateCost(provider, model, tokensInput, tokensOutput);
    recordMeteredSpend({
      provider, model, costUsd: streamCost,
      tokensInput, tokensOutput, at: Date.now(), stream: true, burned: false, task: request.task,
    });
    const response: LLMResponse = {
      content: finalContent,
      provider,
      model,
      family: PROVIDER_FAMILY[provider],
      tokensInput,
      tokensOutput,
      costUsd: streamCost,
      cached: false,
    };
    if (cassetteMode === 'record') recordLlmCassette(request, cassetteKey, response);
    persistCostLog(request, response, task ?? request.task ?? 'stream', Date.now() - streamStart);
    if (getTraceContext()) traceLLMGeneration(request, response, task ?? request.task ?? 'stream', Date.now() - streamStart);
    return response;
  } catch (err) {
    if (cassetteMode === 'record') recordLlmCassette(request, cassetteKey, undefined, err);
    throw err;
  }
}

/**
 * Get available providers (client configured, regardless of circuit state)
 */
export function getAvailableProviders(): LLMProvider[] {
  const providers: LLMProvider[] = [];
  if (getDeepSeekClient()) providers.push("deepseek");
  if (getGLMClient()) providers.push("glm");
  if (getOpenAIClient()) providers.push("openai");
  if (getAnthropicClient()) providers.push("anthropic");
  if (getKimiClient()) providers.push("kimi");
  if (getGoogleClient()) providers.push("google");
  if (getFreepoolEndpoints().length > 0) providers.push("freepool");
  return providers;
}

/**
 * Freepool endpoints that are configured AND not quota-cooled. The preflight
 * uses this so a run doesn't burn its retrieval budget when every free lane
 * is known-dead until its daily/TPD reset.
 */
export function getFreepoolAliveEndpoints(): string[] {
  const now = Date.now();
  return getFreepoolEndpoints()
    .filter(ep => (ENDPOINT_COOLDOWNS.get(ep.name) ?? 0) <= now)
    .map(ep => ep.name);
}

/**
 * Health-check ping timeout — a hung provider endpoint must not stall
 * checkLLMHealth indefinitely. The underlying request is left to finish
 * in the background (1-token ping, negligible cost).
 */
function pingTimeout<T>(p: Promise<T>, ms = 10_000, label = 'health ping'): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    ),
  ]);
}

/**
 * Health check for all five providers.
 */
export async function checkLLMHealth(): Promise<Record<LLMProvider, boolean>> {
  const health: Record<LLMProvider, boolean> = { deepseek: false, glm: false, openai: false, anthropic: false, kimi: false, google: false, freepool: false };

  // Zero-cost rehearsal: a health check is still a billed call on paid
  // providers — only ping the free tier.
  if (isFreeRun()) {
    try {
      const [first] = getFreepoolEndpoints();
      if (first) {
        const client = getFreepoolClient(first);
        await pingTimeout(client.chat.completions.create({
          model: first.fastModel,
          max_tokens: 1,
          messages: [{ role: "user", content: "ping" }],
        }));
        health.freepool = true;
      }
    } catch (err) {
      console.error("Freepool health check failed:", err);
    }
    return health;
  }

  // Test DeepSeek
  try {
    const client = getDeepSeekClient();
    if (client) {
      await pingTimeout(client.chat.completions.create({
        model: env.DEEPSEEK_MODEL_FAST,
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      }));
      health.deepseek = true;
    }
  } catch (err) {
    console.error("DeepSeek health check failed:", err);
  }

  // Test GLM (z.ai)
  try {
    const client = getGLMClient();
    if (client) {
      await pingTimeout(client.chat.completions.create({
        model: env.GLM_MODEL || "glm-4.5",
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      }));
      health.glm = true;
    }
  } catch (err) {
    console.error("GLM health check failed:", err);
  }

  // Test OpenAI
  try {
    const client = getOpenAIClient();
    if (client) {
      await pingTimeout(client.models.list());
      health.openai = true;
    }
  } catch (err) {
    console.error("OpenAI health check failed:", err);
  }
  
  // Test Anthropic — P0-FIX: actual API call instead of just checking if client exists
  try {
    const client = getAnthropicClient();
    if (client) {
      await pingTimeout(client.messages.create({
        model: "claude-sonnet-5",
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      } as any));
      health.anthropic = true;
    }
  } catch (err) {
    console.error("Anthropic health check failed:", err);
  }

  // Test Kimi (Moonshot)
  try {
    const client = getKimiClient();
    if (client) {
      await pingTimeout(client.chat.completions.create({
        model: KIMI_MODEL,
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      } as any));
      health.kimi = true;
    }
  } catch (err) {
    console.error("Kimi health check failed:", err);
  }

  // Test Google (Gemini)
  try {
    const client = getGoogleClient();
    if (client) {
      await pingTimeout(client.chat.completions.create({
        model: "gemini-3.8-flash",
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      }));
      health.google = true;
    }
  } catch (err) {
    console.error("Google health check failed:", err);
  }

  // Test freepool — ping the first configured free-tier endpoint only
  // (a full cascade ping would burn free quota on every health check).
  try {
    const [first] = getFreepoolEndpoints();
    if (first) {
      const client = getFreepoolClient(first);
      await pingTimeout(client.chat.completions.create({
        model: first.fastModel,
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      }));
      health.freepool = true;
    }
  } catch (err) {
    console.error("Freepool health check failed:", err);
  }

  return health;
}

/** Get the LLMFamily for a completed response — pass this to producerFamily on subsequent verification calls. */
export function getResponseFamily(response: LLMResponse): LLMFamily {
  return response.family;
}
