/**
 * Think Tank Dispatcher — Autonomous brain (PRIMARY product path)
 * ─────────────────────────────────────────────────────────────
 * Studio is a paid add-on. This module is the core NomosX loop:
 *
 *   SENSE → DECIDE → DISPATCH → runAndPublishInquiry()
 *
 * Modes:
 *   • breaking  — 2×/day radar + Editor-in-Chief (auto-scan cron)
 *   • weekly    — editorial plan + signal fallback (generate-briefs cron)
 *
 * Crons are thin HTTP wrappers; all logic lives here.
 */

import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { isThinkTankEnabled } from '@/lib/worker/think-tank-queue';
import { assertExecutionActive, getExecutionSignal, withExecutionDeadline } from '@/lib/worker/execution-scope';
import { isFreeRun } from '@/lib/free-run';
import { runAndPublishInquiry, type InquiryPublishResult } from "./inquiry-orchestrator";
import { publicationTypeToDepth } from "./inquiry-funnel-utils";
import { runTopicRadar } from "./topic-radar";
import { editorialTriage, diversifyTriagePool, type EditorialDecision } from "./editor-in-chief";
import type { InquiryDepth } from "@/lib/types/inquiry";
// Search providers are now used by the evidence-gatherer module directly

// ─── Config ────────────────────────────────────────────────────

const DEFAULT_WEEKLY_MAX = 10;
const DEFAULT_BREAKING_MAX = 2;
// Claude §2: hard cap ≈$5 per 3-subject cycle (was $20 — run-12 spent
// fractions of it only because everything degraded to glm-4.5-air).
const DEFAULT_BREAKING_BUDGET_USD = Number(process.env.NOMOSX_CYCLE_BUDGET_USD ?? 5);

/**
 * Select publication format based on the EDITORIAL ANGLE of the signal.
 *
 * All formats share the SAME quality bar. The difference is PURPOSE, not rigor:
 *
 *   Signal Brief     — ALERT: "Something important just happened" → inform NOW
 *   Decision Memo    — ACTION: "A decision is pending" → help decide
 *   Article          — ANALYSIS: "This needs to be understood" → deep comprehension
 *   Strategic Report — STRATEGY: "A structural shift is underway" → plan long-term
 *
 * Selection is based on signalType (the NATURE of the event), NOT on signal
 * strength or priority score. Quality is enforced uniformly by the publication gate.
 */
export function selectFormatFromSignal(
  signalType: string,
  _priorityScore: number
): string {
  switch (signalType) {
    // ── ALERT: something new emerged → Signal Brief ──
    case "NEW_EVIDENCE":
      return "SUMMARY_BRIEF";
    case "DATA_RELEASE":
      return "SUMMARY_BRIEF";

    // ── ACTION: a decision is pending → Decision Memo ──
    case "POLICY_CHANGE":
      return "DECISION_MEMO";

    // ── FOLLOW-UP: the world moved on a covered dossier → Update Note ──
    case "PREDICTION_TRIGGER":
      return "UPDATE_NOTE";

    // ── ANALYSIS: this needs to be understood → Article ──
    case "CONTRADICTION":
      return "ARTICLE";

    // ── STRATEGY: structural shift → Strategic Report ──
    case "TREND_BREAK":
      return "STRATEGIC_REPORT";
    case "METHODOLOGY_SHIFT":
      return "STRATEGIC_REPORT";

    // ── Default: Article (the analytical default) ──
    default:
      return "ARTICLE";
  }
}

export type ThinkTankCycleMode = "breaking" | "weekly";

export type ThinkTankStrategy = "breaking" | "editorial" | "signal";

export interface ThinkTankDispatchItem {
  question: string;
  depth: InquiryDepth;
  domain?: string;
  verticalId?: string;
  verticalSlug?: string;
  signalId?: string;
  requireResearcherSignOff?: boolean;
  strategy: ThinkTankStrategy;
  metadata?: Record<string, unknown>;
  /** Retry number for a HELD-signal retry (1 = first retry) — also marks the
   * item as needing the duplicate-title bypass (the prior artifact was HELD,
   * never published, so dedup must not block the retry). */
  retryAttempt?: number;
  /** Serialized diagnosis of the prior failed attempt (gate reasons + DA kill
   * shot + diagnoses) — injected into the pipeline as priorFailureFeedback so
   * the retry corrects the actual defect instead of repeating it. */
  priorFailureFeedback?: string;
  /** Targeted retrieval queries distilled by the prior attempt's gate/DA —
   * scouted as a bounded evidence mission so the retry repairs the corpus
   * gap the diagnosis identified. */
  priorEvidenceQueries?: string[];
  /** P0-A: verified falsifiable forecast question — drives questionSpec,
   * the swarm ballot and the published thesis. Set only after
   * verifyDispatchQuestion passes; absent means the item was never
   * question-verified and must not dispatch. */
  forecastQuestion?: string;
}

/** Serializable cycle checkpoint — stored on the Job row between items. */
export interface ThinkTankCycleProgress {
  items: ThinkTankDispatchItem[];
  doneKeys: string[];
  counts: {
    published: number;
    held: number;
    skipped: number;
    failed: number;
    totalCostUsd: number;
    topics: string[];
  };
  updatedAt: string;
}

export interface ThinkTankCycleOptions {
  mode: ThinkTankCycleMode;
  /** Override slot cap (breaking defaults to 2, weekly to remaining cadence) */
  maxPublications?: number;
  budgetUsd?: number;
  dryRun?: boolean;
  /** Bypass weekly cadence check — force publication even if slots are full */
  bypassCadence?: boolean;
  /** Resume state from a crashed/reclaimed attempt — the stored dispatch list
   * is reused verbatim (no radar re-run) and already-finished items are
   * skipped. Written by the durable worker via onProgress. */
  resume?: ThinkTankCycleProgress;
  /** Called after collection and after each item completes — the caller
   * persists it on the Job row so a reclaim resumes mid-cycle. */
  onProgress?: (progress: ThinkTankCycleProgress) => Promise<void> | void;
}

export interface ThinkTankDispatchOutcome {
  item: ThinkTankDispatchItem;
  result: InquiryPublishResult;
}

export interface ThinkTankCycleResult {
  mode: ThinkTankCycleMode;
  success: boolean;
  durationMs: number;
  cadence: {
    weeklyMax: number;
    publishedThisWeek: number;
    remainingSlots: number;
  };
  collected: number;
  published: number;
  held: number;
  skipped: number;
  failed: number;
  totalCostUsd: number;
  decideCostUsd: number;
  outcomes: ThinkTankDispatchOutcome[];
  topics: string[];
  errors: string[];
  phases?: Record<string, unknown>;
}

export interface CadenceState {
  weeklyMax: number;
  publishedThisWeek: number;
  remainingSlots: number;
  verticalPubCounts: Map<string, number>;
}

// ─── Cadence (shared) ──────────────────────────────────────────

export function getWeeklyPublicationMax(): number {
  const parsed = Number.parseInt(process.env.NOMOSX_WEEKLY_PUBLICATION_MAX || "", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_WEEKLY_MAX;
  return Math.min(parsed, 25);
}

export async function getCadenceState(): Promise<CadenceState> {
  const oneWeekAgo = new Date(Date.now() - 7 * 86400000);
  const weeklyMax = getWeeklyPublicationMax();

  const [publishedThisWeek, recentPubs] = await Promise.all([
    prisma.thinkTankPublication.count({
      where: { status: "PUBLISHED", publishedAt: { gte: oneWeekAgo } },
    }),
    prisma.thinkTankPublication.groupBy({
      by: ["verticalId"],
      where: { publishedAt: { gte: oneWeekAgo } },
      _count: true,
    }),
  ]);

  const verticalPubCounts = new Map<string, number>();
  for (const row of recentPubs) {
    verticalPubCounts.set(row.verticalId, row._count);
  }

  return {
    weeklyMax,
    publishedThisWeek,
    remainingSlots: Math.max(0, weeklyMax - publishedThisWeek),
    verticalPubCounts,
  };
}

export function verticalHasCapacity(
  verticalId: string,
  verticalConfig: unknown,
  verticalPubCounts: Map<string, number>
): boolean {
  const maxPerWeek =
    (verticalConfig as { maxPublicationsPerWeek?: number } | null)?.maxPublicationsPerWeek ?? 3;
  return (verticalPubCounts.get(verticalId) || 0) < maxPerWeek;
}

function emptyResult(mode: ThinkTankCycleMode, cadence: CadenceState, started: number): ThinkTankCycleResult {
  return {
    mode,
    success: true,
    durationMs: Date.now() - started,
    cadence: {
      weeklyMax: cadence.weeklyMax,
      publishedThisWeek: cadence.publishedThisWeek,
      remainingSlots: cadence.remainingSlots,
    },
    collected: 0,
    published: 0,
    held: 0,
    skipped: 0,
    failed: 0,
    totalCostUsd: 0,
    decideCostUsd: 0,
    outcomes: [],
    topics: [],
    errors: [],
  };
}

// ─── Item collectors ───────────────────────────────────────────

function breakingDecisionToItem(decision: EditorialDecision): ThinkTankDispatchItem {
  const leadResearcher = decision.classification.researchers[0];

  // Map editorial action → Inquiry depth (4 formats = 4 angles, same quality bar)
  const depth: InquiryDepth = decision.action === 'publish_strategic' ? 'strategic'
    : decision.action === 'publish_brief' ? 'deep'
    : decision.action === 'publish_memo' ? 'standard'
    : decision.action === 'publish_signal' ? 'surface'
    : 'deep'; // fallback for monitor/skip (shouldn't reach here)

  return {
    question: decision.researchQuestion?.trim() || decision.topic.title,
    depth,
    domain: decision.classification.primaryDomain,
    verticalSlug: decision.classification.verticalSlug,
    // P0-A: the EiC's forecastQuestion is a CANDIDATE — it still must pass
    // verifyDispatchQuestion in the preflight loop before dispatch.
    forecastQuestion: decision.forecastQuestion?.trim() || undefined,
    // Don't pass providers or perProvider — let the pipeline's smart selector + DEFAULT_ACADEMIC_PROVIDERS merge handle it
    strategy: "breaking",
    metadata: {
      decision: decision.action,
      reasoning: decision.reasoning,
      priority: decision.priority,
      urgency: decision.classification.urgency,
      leadResearcher: leadResearcher?.profile.name,
      isCrossDomain: decision.classification.isCrossDomain,
      collaborators: decision.classification.researchers.slice(1).map((r) => r.profile.name),
      radarSource: decision.topic.sourceType,
      radarScore: decision.topic.score,
      crossChannelBoost: decision.topic.crossChannelBoost ?? 0,
      channels: decision.topic.channels ?? [],
      originalHeadline: decision.topic.title,
      // The article that made the radar pick this topic — seeded into the
      // corpus via signal.sourceIds in ensureSignalForItem so breaking
      // dispatches don't get judged on academic-only evidence (prod
      // forensic 2026-11-28: thesis_insufficient on a CURRENT event while
      // the triggering news never reached the reader).
      triggeringArticle: decision.topic.url ? {
        title: decision.topic.title,
        url: decision.topic.url,
        source: decision.topic.source,
        publishedAt: decision.topic.publishedAt?.toISOString() ?? null,
        summary: decision.topic.summary?.slice(0, 500) ?? null,
      } : undefined,
    },
  };
}

/**
 * Context handed to the question verifier. The EiC's own `reasoning` is
 * produced by the model that may have invented the referent, so it cannot
 * ground it on its own (audit 2026-12-01, P1-3): the radar's observed facts
 * (title, summary, source, URL, date) come first and are labelled as such.
 */
function verifierContext(decision: { reasoning?: string; topic: { title?: string; summary?: string; source?: string; url?: string; publishedAt?: Date | null } }): string {
  const t = decision.topic;
  const observed = [
    t.title && `Radar headline: ${t.title}`,
    t.summary && `Radar summary: ${String(t.summary).slice(0, 600)}`,
    t.source && `Source: ${t.source}`,
    t.url && `URL: ${t.url}`,
    t.publishedAt instanceof Date && !isNaN(t.publishedAt.getTime()) && `Published: ${t.publishedAt.toISOString().slice(0, 10)}`,
  ].filter(Boolean).join('\n');
  const editorial = decision.reasoning ? `Editor-in-chief reasoning (model-generated, not evidence): ${decision.reasoning}` : '';
  return [observed && `OBSERVED (radar):\n${observed}`, editorial].filter(Boolean).join('\n\n');
}

// ─── Pre-flight academic source viability check ─────────────────
//
// Before committing 35+ minutes of pipeline compute to a topic, verify that
// academic literature actually exists for the reformulated research question.
// This prevents the pipeline from producing news-heavy reports with 0% grounding
// that always end up HELD.
//
// Strategy: lightweight parallel search on OpenAlex + Crossref + Semantic Scholar
// with a 12s timeout per provider. If fewer than MIN_ACADEMIC_SOURCES are found
// across all three, the topic is rejected and the next candidate is tried.

// Thresholds are now managed by the evidence-gatherer module

/**
 * Preflight source check — now delegates to the adaptive evidence gatherer.
 * The gatherer decomposes the question into sub-angles, searches each across
 * 4 providers (OpenAlex, Crossref, Semantic Scholar, ArXiv), combines + dedups,
 * and reassesses semantic alignment. Returns a reformulated question if needed.
 */
async function preflightSourceCheck(researchQuestion: string, domain?: string): Promise<{
  viable: boolean;
  academicCount: number;
  details: string;
  semanticAligned: boolean;
  semanticScore: number;
  semanticReasoning: string;
  reformulatedQuestion: string | null;
  subAngles: string[];
  strategy: string;
  /** Phase 1.3 — typed-needs coverage of the probed pool: a subject is
   *  engaged when its critical needs (recent news + official/series) are
   *  coverable, not just when academic bases return hits. */
  needsMissing: string[];
  contractApplied: boolean;
  epistemic: { academicCount: number; institutionalCount: number; newsCount: number; webCount: number; academicRatio: number };
}> {
  // Use the adaptive evidence gatherer — it decomposes, searches, and reassesses
  const { gatherEvidence } = await import('./evidence-gatherer');
  const result = await gatherEvidence(researchQuestion, {
    maxSubAngles: 4,
    maxSourcesPerAngle: 8,
    domain,
    includeWeb: true, // Enable web search + news + institutional providers
  });

  // Phase 1.1/1.3 — composition contract on the probed pool. The gatherer
  // samples academic + web + news; the contract checks whether the typed
  // needs of the question are coverable. Advisory here (dispatch still keys
  // on `viable`) — the motif feeds the corrective loop downstream.
  let contract: { applied: boolean; met: boolean; missing: string[] } = { applied: false, met: true, missing: [] };
  try {
    const { evaluateCompositionContract } = await import('./evidence-contract');
    contract = evaluateCompositionContract({
      question: researchQuestion,
      sources: result.sources.map(s => ({ id: s.id, title: s.title, provider: s.provider, year: typeof s.year === 'number' ? s.year : (Number(s.year) || undefined) })),
      domain: domain ?? 'default',
    });
  } catch { /* contract evaluation is advisory — never block preflight */ }

  return {
    viable: result.viable,
    academicCount: result.sources.length,
    details: `strategy=${result.strategy}, subAngles=${result.subAngles.length}, semantic=${Math.round(result.semanticScore * 100)}%${contract.applied ? `, needs=${contract.met ? 'met' : contract.missing.join(',')}` : ''}`,
    semanticAligned: result.semanticScore >= 0.5,
    semanticScore: result.semanticScore,
    semanticReasoning: result.semanticReasoning,
    reformulatedQuestion: result.reformulatedQuestion,
    subAngles: result.subAngles,
    strategy: result.strategy,
    needsMissing: contract.missing,
    contractApplied: contract.applied,
    epistemic: result.epistemic,
  };
}

/**
 * HELD RETRY — a held signal is a pending obligation, not a verdict.
 * Signals the gate held get re-dispatched after a cooldown, carrying the
 * persisted failure diagnosis as priorFailureFeedback — the retry corrects
 * the actual defect (missing evidence dimension, unsupported projection,
 * structural gap) instead of repeating the same analysis. Bounded:
 *   • cooldown 20h between attempts (fresh evidence may exist)
 *   • retry budget = HOLD decision count on the signal (max 2 retries)
 *   • `maxItems` caps per-cycle spend — retries never starve fresh work
 * Shared by breaking AND weekly collection — a held obligation drains in
 * whichever mode runs next.
 */
async function collectHeldRetryItems(maxItems = 1): Promise<{ items: ThinkTankDispatchItem[]; errors: string[] }> {
  const items: ThinkTankDispatchItem[] = [];
  const errors: string[] = [];
  try {
    const HELD_RETRY_COOLDOWN_MS = Number(process.env.HELD_RETRY_COOLDOWN_MS ?? 20 * 3600_000);
    const HELD_MAX_RETRIES = 2;
    // Zombie guard: a signal detected >30d ago is stale — retrying a
    // month-old topic burns a run on yesterday's news.
    const HELD_MAX_AGE_MS = 30 * 86400_000;
    const heldSignals = await prisma.signal.findMany({
      where: {
        status: "HELD",
        updatedAt: { lt: new Date(Date.now() - HELD_RETRY_COOLDOWN_MS) },
        detectedAt: { gte: new Date(Date.now() - HELD_MAX_AGE_MS) },
        priorityScore: { gte: 55 }, // only signals worth a second spend
      },
      orderBy: { priorityScore: "desc" },
      take: 8,
      select: { id: true, title: true, verticalId: true, signalType: true, priorityScore: true },
    });
    // Topic-level circuit breaker: HELD_MAX_RETRIES is per-signalId, but the
    // same question re-enters via NEW signal rows — live evidence: the
    // energy-transition question burned 5 identical runs. Cluster HOLD
    // decisions by normalized title so a question can't retry forever
    // through fresh signal IDs.
    const normTitle = (t: string) => (t || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    const clusterHolds = new Map<string, number>();
    try {
      const recentHoldDecisions = await prisma.editorialDecision.findMany({
        where: { decision: "HOLD", createdAt: { gte: new Date(Date.now() - 30 * 86400_000) } },
        select: { signal: { select: { title: true } } },
        take: 300,
      });
      for (const d of recentHoldDecisions) {
        const k = normTitle(d.signal?.title || '');
        if (k) clusterHolds.set(k, (clusterHolds.get(k) || 0) + 1);
      }
    } catch {
      // Cluster lookup is best-effort — a failure must not disable the
      // whole held-retry path; per-signal counting still applies below.
    }
    // Retry the CLOSEST-TO-PUBLISHABLE hold first, not the highest-priority
    // signal: a trust-39 hold one gate-check away from publishing has far
    // better marginal odds per dollar than a trust-15 hold on a "hot" topic.
    // lastHold.checks carries the persisted trustScore/qualityScore/diagnoses.
    const candidates: { sig: (typeof heldSignals)[number]; priorHolds: number; lastTrust: number; lastQuality: number; lastHold: { checks: unknown; reasons: string[] } | null }[] = [];
    for (const sig of heldSignals) {
      const clusterKey = normTitle(sig.title);
      if ((clusterHolds.get(clusterKey) || 0) >= HELD_MAX_RETRIES) {
        console.log(`[ThinkTank] HELD CIRCUIT BREAKER: "${sig.title.slice(0, 60)}" — ${(clusterHolds.get(clusterKey) || 0)} cluster holds ≥ ${HELD_MAX_RETRIES}, parked`);
        continue;
      }
      const priorHolds = await prisma.editorialDecision.count({
        where: { signalId: sig.id, decision: "HOLD" },
      });
      if (priorHolds > HELD_MAX_RETRIES) continue;
      const lastHold = await prisma.editorialDecision.findFirst({
        where: { signalId: sig.id, decision: "HOLD" },
        orderBy: { createdAt: "desc" },
        select: { checks: true, reasons: true },
      });
      const checks = (lastHold?.checks ?? {}) as Record<string, unknown>;
      candidates.push({
        sig,
        priorHolds,
        lastTrust: typeof checks.trustScore === 'number' ? checks.trustScore : 0,
        lastQuality: typeof checks.qualityScore === 'number' ? checks.qualityScore : 0,
        lastHold: lastHold as { checks: unknown; reasons: string[] } | null,
      });
    }
    candidates.sort((a, b) =>
      (b.lastTrust - a.lastTrust) || (b.lastQuality - a.lastQuality) || (b.sig.priorityScore - a.sig.priorityScore),
    );
    for (const { sig, priorHolds, lastHold } of candidates.slice(0, maxItems)) {
      const checks = (lastHold?.checks ?? {}) as Record<string, unknown>;
      const feedback = typeof checks.failureFeedback === "string" && checks.failureFeedback.length > 10
        ? checks.failureFeedback
        : (lastHold?.reasons ?? []).join("\n");
      const evidenceQueries = (Array.isArray(checks.evidenceQueries) ? checks.evidenceQueries : [])
        .filter((q): q is string => typeof q === 'string' && q.length > 10)
        .slice(0, 6);
      // Evidence-bounded question reformulation: when the hold is a deep
      // trust failure WITH an adversarial framing signal, retrieval repair
      // alone cannot fix a presupposition the corpus contradicts (observed:
      // 1.5°C memo — DA kill shot "category error", two HELD attempts).
      // One cheap call proposes a narrower on-topic question; deterministic
      // validation decides acceptance — the original is kept on any refusal.
      let dispatchQuestion = sig.title;
      let reformulation: { original: string; question: string; rationale: string } | undefined;
      try {
        const { shouldAttemptQuestionReformulation, reformulateHeldQuestion } = await import('./question-reformulator');
        const decision = shouldAttemptQuestionReformulation({
          lastTrust: typeof checks.trustScore === 'number' ? checks.trustScore : undefined,
          feedback: typeof checks.failureFeedback === 'string' ? checks.failureFeedback : (lastHold?.reasons ?? []).join('\n'),
          evidenceQueries,
        });
        if (decision.attempt) {
          const reframed = await reformulateHeldQuestion({
            originalQuestion: sig.title,
            feedback: typeof checks.failureFeedback === 'string' ? checks.failureFeedback : (lastHold?.reasons ?? []).join('\n'),
            evidenceQueries,
          });
          if (reframed) {
            dispatchQuestion = reframed.question;
            reformulation = { original: sig.title, question: reframed.question, rationale: reframed.rationale };
          }
        }
      } catch { /* reformulation is advisory — never block the retry */ }
      // P0-A: the retry's question must re-verify against CURRENT signals —
      // a stale title or a reformulation that drifted off the news is
      // abandoned with its motif, not re-spent on.
      const { verifyDispatchQuestion } = await import('./question-verifiers');
      const vq = await verifyDispatchQuestion({
        question: dispatchQuestion,
        topicTitle: sig.title,
        signalContext: feedback.slice(0, 2000),
      });
      if (!vq.pass) {
        console.log(`[QUESTION-GATE] ❌ HELD RETRY abandoned "${dispatchQuestion.slice(0, 60)}" — ${vq.motif}`);
        continue;
      }
      console.log(`[ThinkTank] HELD RETRY: "${sig.title.slice(0, 60)}" — attempt ${priorHolds + 1} (lastTrust=${checks.trustScore ?? '?'}, feedback ${feedback.length}ch, ${evidenceQueries.length} evidence queries${reformulation ? ', QUESTION REFORMULATED' : ''}) | forecastQ: "${vq.forecastQuestion?.slice(0, 70)}"`);
      items.push({
        question: dispatchQuestion,
        depth: publicationTypeToDepth(selectFormatFromSignal(sig.signalType, sig.priorityScore)),
        verticalId: sig.verticalId,
        signalId: sig.id,
        strategy: "signal",
        retryAttempt: priorHolds + 1,
        priorFailureFeedback: feedback || undefined,
        priorEvidenceQueries: evidenceQueries.length ? evidenceQueries : undefined,
        forecastQuestion: vq.forecastQuestion,
        metadata: {
          signalType: sig.signalType, priorityScore: sig.priorityScore, heldRetry: true,
          ...(reformulation ? { questionReformulation: reformulation } : {}),
        },
      });
    }
  } catch (err) {
    errors.push(`Held-retry collection: ${String(err instanceof Error ? err.message : err).slice(0, 150)}`);
  }
  return { items, errors };
}

async function collectBreakingItems(
  maxPublications: number,
  budgetUsd: number
): Promise<{ items: ThinkTankDispatchItem[]; decideCostUsd: number; phases: Record<string, unknown>; questionGate?: { costUsd: number; rejected: number }; errors: string[] }> {
  const errors: string[] = [];
  const detectStart = Date.now();

  const radarResult = await runTopicRadar({ maxTopics: 40, includeAcademic: true });
  const detectMs = Date.now() - detectStart;

  // ── PREDICTION WATCH (P2/7): close the forecast loop ──
  // Match today's radar topics against OPEN predictions' falsification
  // triggers. A firing means the world moved on a dossier we covered —
  // it becomes a dispatch item (UPDATE_NOTE) in this same cycle.
  let watchItems: ThinkTankDispatchItem[] = [];
  try {
    const { runPredictionWatch } = await import('./prediction-watch');
    const verticals = await prisma.vertical.findMany({
      where: { isActive: true }, select: { id: true, slug: true },
    });
    const verticalIds = new Map(verticals.map(v => [v.slug, v.id]));
    const watch = await runPredictionWatch(radarResult.topics, { verticalIds });
    watchItems = watch.items.map(w => ({
      question: w.question,
      depth: publicationTypeToDepth('UPDATE_NOTE'),
      verticalId: w.verticalId,
      signalId: w.signalId,
      strategy: 'signal' as const,
      metadata: {
        signalType: 'PREDICTION_TRIGGER',
        predictionId: w.predictionId,
        briefId: w.briefId,
        triggerScore: w.score,
        publicationType: 'UPDATE_NOTE',
      },
    }));
  } catch (err) {
    errors.push(`Prediction watch: ${String(err instanceof Error ? err.message : err).slice(0, 150)}`);
  }

  // ── HELD RETRY — before the empty-radar early return: a quiet radar day
  // is exactly when cycle capacity should go to discharging held obligations.
  const heldRetry = await collectHeldRetryItems(1);
  const heldRetryItems = heldRetry.items;
  errors.push(...heldRetry.errors);

  if (radarResult.topics.length === 0) {
    return {
      items: [...watchItems, ...heldRetryItems],
      decideCostUsd: 0,
      phases: { detect: { durationMs: detectMs, topicsFound: 0, windowFile: radarResult.windowFile } },
      errors,
    };
  }

  // Request 3x more candidates than needed so pre-flight check can filter
  // without running out of options. Bounded by the radar output itself —
  // the old hard cap of 6 meant --max=10 still only ever triaged 6 topics.
  const candidatePool = Math.min(maxPublications * 3, radarResult.topics.length);
  // Paired-window sim: vertical round-robin surfaces publishable subjects
  // the score order never reaches (20-30% pool overlap only). The full
  // radar list still feeds corrective re-triage; only this view diversifies.
  const triageTopics = diversifyTriagePool(radarResult.topics, { k: 15, minScore: 40 });
  const decideStart = Date.now();
  // Research agenda — the desk's cumulative coverage account. Built once
  // per cycle (2 indexed DB reads, no LLM); empty/failure = triage
  // proceeds exactly as before.
  const { buildResearchAgendaContext } = await import('./research-agenda');
  const agenda = await buildResearchAgendaContext();
  if (agenda.deficitSlugs.length > 0) {
    console.log(`[ThinkTank] AGENDA: under-covered domains: ${agenda.deficitSlugs.join(', ')} (${agenda.coverage.map(c => `${c.slug}:${c.pubsInWindow}`).join(' ')})`);
  }
  const triageResult = await editorialTriage(triageTopics, {
    maxPublications: candidatePool,
    budgetUsd,
    agenda,
  });
  const decideMs = Date.now() - decideStart;

  // ── Pre-flight: Adaptive Evidence Gathering ──
  // Instead of just counting sources, the gatherer:
  //   1. Searches the question directly
  //   2. If misaligned/insufficient → decomposes into sub-angles
  //   3. Searches each sub-angle across 4 providers
  //   4. Combines + dedups + reassesses
  //   5. Returns a reformulated question if the original was misaligned
  const viableItems: ThinkTankDispatchItem[] = [];
  const preflightResults: Array<{ question: string; viable: boolean; count: number; details: string; semanticScore: number; semanticReasoning: string; strategy: string }> = [];
  let questionGateCostUsd = 0;

  // Pre-validate up to 2x the publication target: when a dispatched
  // candidate is held after the escalation ladder (revision → regeneration),
  // the dispatch loop falls back to the next PRE-VALIDATED spare instead of
  // wasting the slot. Topic-level fallback — the gate is never relaxed.
  // Claude §1.2: hard cap of 3 NEW subjects per cycle — run-12's EiC
  // retained 9 candidates; spend concentrates on the best three.
  const CYCLE_MAX_NEW_SUBJECTS = Math.max(1, Number(process.env.NOMOSX_CYCLE_MAX_SUBJECTS ?? 3) || 3);
  const preflightTarget = Math.min(maxPublications * 2, triageResult.decisions.length, CYCLE_MAX_NEW_SUBJECTS * 2);
  const tryDecision = async (decision: (typeof triageResult.decisions)[number]): Promise<void> => {
    const question = decision.researchQuestion?.trim() || decision.topic.title;
    const { verifyDispatchQuestion } = await import('./question-verifiers');

    // ── Cheap screen FIRST: question-gate rejections are ~10× more common
    // than corpus rejections and cost ~$0.02-0.05, while gatherEvidence
    // fans out to 4-8 providers + sub-angle searches (~$0.05-0.15 + paid
    // APIs). Run 16: all 3 EiC picks paid the gatherer then died at the
    // gate — verify the question before paying for evidence. ──
    let vq = await verifyDispatchQuestion({
      question,
      topicTitle: decision.topic.title,
      signalContext: verifierContext(decision),
      // The EiC's own forecastQuestion is evaluated FIRST — it selected
      // this topic partly on that question; generation is the fallback.
      candidateForecastQuestion: (decision as { forecastQuestion?: string }).forecastQuestion,
    });
    questionGateCostUsd += vq.costUsd ?? 0;
    if (!vq.pass) {
      console.log(`[QUESTION-GATE] ❌ "${question.slice(0, 60)}" — rejected: ${vq.motif} (quality=${vq.checks.quality} ambiguity=${vq.checks.ambiguity} resolvable=${vq.checks.resolvable}) | forecastQ: "${(vq.forecastQuestion ?? '(none generated)').slice(0, 110)}"`);
      preflightResults.push({
        question: question.slice(0, 80), viable: false, count: 0,
        details: `question_gate:${vq.motif}`, semanticScore: 0,
        semanticReasoning: `rejected by question verifier — ${vq.motif}`, strategy: 'question_gate',
      });
      return;
    }

    // ── Evidence gatherer — only reached by question-verified candidates ──
    const preflightStart = Date.now();
    // A gatherer/provider crash must mark the topic unviable, not kill the cycle
    let check: Awaited<ReturnType<typeof preflightSourceCheck>>;
    try {
      check = await preflightSourceCheck(question, decision.classification.primaryDomain);
    } catch (err) {
      const preflightMs = Date.now() - preflightStart;
      console.warn(`[PREFLIGHT] ❌ "${question.slice(0, 60)}" — gatherer failed: ${String(err instanceof Error ? err.message : err).slice(0, 120)} (${preflightMs}ms)`);
      preflightResults.push({
        question: question.slice(0, 80),
        viable: false,
        count: 0,
        details: `gatherer-error: ${String(err instanceof Error ? err.message : err).slice(0, 100)}`,
        semanticScore: 0,
        semanticReasoning: 'preflight crashed — treated as unviable',
        strategy: 'error',
      });
      return;
    }
    const preflightMs = Date.now() - preflightStart;

    preflightResults.push({
      question: question.slice(0, 80),
      viable: check.viable,
      count: check.academicCount,
      details: check.details,
      semanticScore: check.semanticScore,
      semanticReasoning: check.semanticReasoning,
      strategy: check.strategy,
    });

    if (!check.viable) {
      console.log(`[PREFLIGHT] ❌ Skipping "${question.slice(0, 60)}" — ${check.academicCount} sources, semantic=${Math.round(check.semanticScore * 100)}%, strategy=${check.strategy} in ${preflightMs}ms. ${check.semanticReasoning}`);
      return;
    }

    // ── DESK REVIEW — epistemic fitness (the missing stage-1) ──
    // Count-viability says sources EXIST; the desk review asks what KIND.
    // v8 measurement: a local-news crime subject passed the count gate on
    // press coverage alone (semantic 25%), the pipeline executed heroically
    // for 67min/$3.5 and produced trust-50 — no execution excellence turns
    // a journalistic subject into a research note. The v7/v8 pair proves
    // the outcome is predictable AT ENTRY by corpus fitness. Opt-out:
    // NOMOSX_DESK_REVIEW=0.
    const deskReviewOn = process.env.NOMOSX_DESK_REVIEW !== '0';
    if (deskReviewOn) {
      const ep = check.epistemic;
      const academicFloor = ep.academicCount >= 5;
      const ratioFloor = ep.academicRatio >= 0.25 && check.semanticScore >= 0.5;
      if (!academicFloor && !ratioFloor) {
        console.log(`[DESK-REVIEW] ❌ "${question.slice(0, 60)}" — journalistic/thin subject: academic=${ep.academicCount} institutional=${ep.institutionalCount} news=${ep.newsCount} web=${ep.webCount} (ratio=${Math.round(ep.academicRatio * 100)}%, semantic=${Math.round(check.semanticScore * 100)}%) — the pool is press/web-driven, not research ground. Skipped BEFORE pipeline spend.`);
        preflightResults.push({
          question: question.slice(0, 80), viable: false, count: check.academicCount,
          details: `desk_review:epistemic_unfit`, semanticScore: check.semanticScore,
          semanticReasoning: `desk review — academic=${ep.academicCount}, news=${ep.newsCount}, ratio=${Math.round(ep.academicRatio * 100)}%: subject coverable only by press, not research`, strategy: 'desk_review',
        });
        return;
      }
      console.log(`[DESK-REVIEW] ✅ "${question.slice(0, 60)}" — academic=${ep.academicCount} institutional=${ep.institutionalCount} news=${ep.newsCount} ratio=${Math.round(ep.academicRatio * 100)}%`);
    }

    // If the gatherer reformulated the question, the FINAL dispatch
    // question changed — re-verify it once (the verified forecast question
    // is re-derived for the new framing; the EiC candidate is stale).
    const finalQuestion = check.reformulatedQuestion || question;
    if (check.reformulatedQuestion && check.reformulatedQuestion !== question) {
      vq = await verifyDispatchQuestion({
        question: finalQuestion,
        topicTitle: decision.topic.title,
        signalContext: verifierContext(decision),
      });
      questionGateCostUsd += vq.costUsd ?? 0;
      if (!vq.pass) {
        console.log(`[QUESTION-GATE] ❌ "${finalQuestion.slice(0, 60)}" — reformulated question rejected: ${vq.motif} | forecastQ: "${(vq.forecastQuestion ?? '(none generated)').slice(0, 110)}"`);
        preflightResults.push({
          question: finalQuestion.slice(0, 80), viable: false, count: check.academicCount,
          details: `question_gate:${vq.motif}`, semanticScore: check.semanticScore,
          semanticReasoning: `reformulated question rejected — ${vq.motif}`, strategy: 'question_gate',
        });
        return;
      }
    }

    console.log(`[PREFLIGHT] ✅ "${question.slice(0, 60)}" — ${check.academicCount} sources, semantic=${Math.round(check.semanticScore * 100)}%, strategy=${check.strategy} in ${preflightMs}ms${check.reformulatedQuestion ? ` → reformulated: "${check.reformulatedQuestion.slice(0, 60)}"` : ''} | forecastQ: "${vq.forecastQuestion?.slice(0, 70)}"`);
    const item = breakingDecisionToItem(decision);
    if (check.reformulatedQuestion) {
      item.question = check.reformulatedQuestion;
    }
    // The VERIFIED forecast question wins over the EiC's raw candidate —
    // it is what questionSpec, the swarm ballot and the thesis answer.
    item.forecastQuestion = vq.forecastQuestion;
    viableItems.push(item);
  };

  for (const decision of triageResult.decisions) {
    if (viableItems.length >= preflightTarget) break;
    await tryDecision(decision);
  }

  // ── Agentic closure: every selected candidate died at the question gate.
  // Feed the rejection motifs back and let the EiC pick ALTERNATES from the
  // untried radar pool — a think tank iterates instead of ending empty.
  // Bounded: at most one corrective triage, max 2 new candidates, and only
  // when the first pass produced zero viable items. ──
  let correctiveTriageCostUsd = 0;
  if (viableItems.length === 0) {
    const gateMotifs = [...new Set(
      preflightResults
        .filter(r => r.strategy === 'question_gate')
        .map(r => (r.details ?? '').replace(/^question_gate:/, ''))
        .filter(Boolean)
    )].join(', ');
    if (gateMotifs) {
      const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50);
      const tried = new Set(triageResult.decisions.map(d => norm(d.topic.title)));
      const alternates = radarResult.topics.filter(t => !tried.has(norm(t.title)));
      if (alternates.length > 0) {
        console.log(`[ThinkTank] QUESTION-GATE corrective re-triage: ${alternates.length} untried topics | first-pass motifs: ${gateMotifs.slice(0, 160)}`);
        const retryTriage = await editorialTriage(alternates, {
          maxPublications: Math.min(2, maxPublications),
          budgetUsd,
          agenda,
          gateFeedback: gateMotifs,
        });
        correctiveTriageCostUsd = retryTriage.costUsd;
        for (const decision of retryTriage.decisions) {
          if (viableItems.length >= preflightTarget) break;
          await tryDecision(decision);
        }
      }
    }
  }

  // No bypass — if all candidates fail, the cycle produces nothing.
  // This is intentional: better to skip a cycle than waste 5 minutes on a doomed pipeline run.

  return {
    items: [...watchItems, ...heldRetryItems, ...viableItems],
    decideCostUsd: triageResult.costUsd + correctiveTriageCostUsd + questionGateCostUsd,
    questionGate: { costUsd: questionGateCostUsd, rejected: preflightResults.filter(r => !r.viable && r.strategy === 'question_gate').length },
    phases: {
      detect: { durationMs: detectMs, topicsFound: radarResult.topics.length, stats: radarResult.stats, predictionTriggersFired: watchItems.length, windowFile: radarResult.windowFile },
      agenda: {
        windowDays: agenda.windowDays,
        coverage: agenda.coverage.map(c => ({ slug: c.slug, pubs: c.pubsInWindow, deficit: Number(c.deficit.toFixed(2)) })),
        deficitSlugs: agenda.deficitSlugs,
      },
      decide: {
        durationMs: decideMs,
        selected: triageResult.decisions.length,
        skipped: triageResult.skipped,
        costUsd: triageResult.costUsd,
      },
      preflight: {
        checked: preflightResults.length,
        viable: viableItems.length,
        rejected: preflightResults.filter(r => !r.viable).length,
        results: preflightResults,
      },
    },
    errors,
  };
}

async function collectWeeklyItems(
  remainingSlots: number,
  verticalPubCounts: Map<string, number>
): Promise<{ items: ThinkTankDispatchItem[]; decideCostUsd: number; phases: Record<string, unknown>; errors: string[] }> {
  const items: ThinkTankDispatchItem[] = [];
  const errors: string[] = [];

  // P0-A: weekly mode goes through the SAME path as breaking — radar topics
  // → editor-in-chief (forecastQuestion/researchQuestion) → preflight →
  // question verifiers. The editorial planner no longer proposes questions;
  // it only feeds themes to the radar agenda inside editorialTriage.
  const collected = await collectBreakingItems(
    remainingSlots,
    Number(process.env.WEEKLY_BUDGET_USD ?? 10)
  );
  items.push(...collected.items);
  errors.push(...collected.errors);

  // Vertical capacity still applies in weekly mode — drop items whose
  // vertical already hit its weekly publication cap.
  const capacityItems: ThinkTankDispatchItem[] = [];
  for (const item of items) {
    if (!item.verticalId) { capacityItems.push(item); continue; }
    const vertical = await prisma.vertical.findUnique({
      where: { id: item.verticalId },
      select: { id: true, slug: true, config: true },
    }).catch(() => null);
    if (vertical && !verticalHasCapacity(vertical.id, vertical.config, verticalPubCounts)) {
      console.log(`[ThinkTank] WEEKLY CAPACITY: "${item.question.slice(0, 60)}" — vertical ${vertical.slug} at weekly cap, dropped`);
      continue;
    }
    capacityItems.push(item);
  }
  items.length = 0;
  items.push(...capacityItems);

  // Fill remaining slots with NEW high-priority signals — each still must
  // pass the question verifiers before any spend (P0-A).
  const signalSlots = remainingSlots - items.length;
  if (signalSlots > 0) {
    const signals = await prisma.signal.findMany({
      where: {
        status: "NEW",
        priorityScore: { gte: 70 },
        detectedAt: { gte: new Date(Date.now() - 7 * 86400000) },
      },
      orderBy: { priorityScore: "desc" },
      take: signalSlots * 2,
      select: {
        id: true,
        title: true,
        verticalId: true,
        signalType: true,
        priorityScore: true,
      },
    });

    const { verifyDispatchQuestion } = await import('./question-verifiers');
    for (const signal of signals) {
      if (items.length >= remainingSlots) break;

      const vertical = await prisma.vertical.findUnique({
        where: { id: signal.verticalId },
        select: { id: true, slug: true, config: true },
      }).catch(() => null);
      if (vertical && !verticalHasCapacity(vertical.id, vertical.config, verticalPubCounts)) {
        continue;
      }

      const vq = await verifyDispatchQuestion({
        question: signal.title,
        topicTitle: signal.title,
        signalContext: `signalType=${signal.signalType} priorityScore=${signal.priorityScore}`,
      });
      if (!vq.pass) {
        console.log(`[QUESTION-GATE] ❌ signal "${signal.title.slice(0, 60)}" abandoned — ${vq.motif}`);
        continue;
      }

      items.push({
        question: signal.title,
        depth: publicationTypeToDepth(
          selectFormatFromSignal(signal.signalType, signal.priorityScore)
        ),
        verticalId: signal.verticalId,
        verticalSlug: vertical?.slug,
        signalId: signal.id,
        strategy: "signal",
        forecastQuestion: vq.forecastQuestion,
        metadata: {
          signalType: signal.signalType,
          priorityScore: signal.priorityScore,
        },
      });
    }
  }

  return { items, decideCostUsd: collected.decideCostUsd, phases: collected.phases ?? {}, errors };
}

// ─── Dispatch queue ────────────────────────────────────────────

/** Stable per-item identity across worker restarts. */
function dispatchItemKey(item: ThinkTankDispatchItem): string {
  return item.signalId ?? item.question;
}

/**
 * Persist WHY a signal was held as an EditorialDecision. This is the
 * institutional memory the held-retry loop reads back: the next attempt
 * injects `checks.failureFeedback` as priorFailureFeedback so the pipeline
 * corrects the diagnosed defect instead of repeating it blind. The count of
 * HOLD decisions on the signal doubles as the retry budget.
 * Non-blocking by design — a persist failure must never fail the dispatch.
 */
async function persistHeldDiagnostic(
  item: ThinkTankDispatchItem,
  result: {
    error?: string;
    trustScore?: number;
    qualityScore?: number;
    gate?: { reasons?: string[]; decision?: string; diagnoses?: unknown[] };
    pipeline?: { stats?: Record<string, unknown> };
  },
): Promise<void> {
  try {
    const gate = result.gate;
    const reasons = [
      ...(gate?.reasons ?? []).slice(0, 8),
      ...(result.error ? [`pipeline error: ${result.error.slice(0, 200)}`] : []),
    ];
    const daStats = result.pipeline?.stats?.devilsAdvocate as
      | { killShot?: string; topChallenges?: Array<{ type?: string; text?: string }> }
      | undefined;
    if (daStats?.killShot) reasons.push(`DA kill shot: ${String(daStats.killShot).slice(0, 300)}`);
    for (const c of (daStats?.topChallenges ?? []).slice(0, 3)) {
      reasons.push(`[${c.type ?? 'challenge'}] ${String(c.text ?? '').slice(0, 200)}`);
    }
    // Targeted evidence queries distilled by this attempt (DA mission + any
    // deferred gap requests): persisted so the retry scouts the exact missing
    // evidence — the gap is repaired by retrieval, not by a better prompt.
    const pstats = (result.pipeline?.stats ?? {}) as Record<string, unknown>;
    const deferred = (pstats.deferredGapRequests as { queries?: string[] } | undefined)?.queries ?? [];
    const daQueries = (pstats.daEvidenceQueries as string[] | undefined) ?? [];
    const evidenceQueries = [...new Set([...daQueries, ...deferred])]
      .filter(q => typeof q === 'string' && q.length > 10)
      .slice(0, 8);
    // Degraded steps are silent quality loss — a HELD whose cause was an
    // unavailable evaluator/provider must say so or the retry repeats blind
    // (audit: degradedSteps never reached the retry feedback).
    const degraded = (pstats.degradedSteps as Array<{ step?: string; error?: string }> | undefined) ?? [];
    for (const d of degraded.slice(0, 5)) {
      if (d?.step) reasons.push(`degraded step ${d.step}${d.error ? `: ${String(d.error).slice(0, 120)}` : ''}`);
    }
    const verticalId = item.verticalId
      ?? await prisma.signal
        .findUnique({ where: { id: item.signalId! }, select: { verticalId: true } })
        .then(s => s?.verticalId)
        .catch(() => undefined);
    if (!verticalId) return; // cannot satisfy the FK — log-and-skip
    await prisma.editorialDecision.create({
      data: {
        signalId: item.signalId!,
        verticalId,
        decision: 'HOLD',
        reasons,
        checks: {
          failureFeedback: reasons.slice(0, 10).join('\n'),
          qualityScore: result.qualityScore,
          trustScore: result.trustScore,
          gateDecision: gate?.decision,
          diagnoses: (gate?.diagnoses ?? []) as import('@prisma/client').Prisma.InputJsonValue,
          retriedAttempt: item.retryAttempt ?? 0,
          evidenceQueries,
        },
        trustScore: Math.round(result.trustScore ?? 0),
        qualityScore: Math.round(result.qualityScore ?? 0),
      },
    });
  } catch (err) {
    console.warn(`[ThinkTank] HOLD diagnostic persist failed (non-blocking): ${String(err instanceof Error ? err.message : err).slice(0, 150)}`);
  }
}

/**
 * Back every dispatched item with a Signal row. Radar/triage items have no
 * signalId — without one, the completion block cannot write the lifecycle
 * transition (HELD/PUBLISHED/REJECTED) nor persist the hold diagnostic, so a
 * held radar item was permanently dead: no retry, no learning. Reuses a live
 * signal on the same title (<30d, NEW/HELD) before creating a new row —
 * HELD signals are exactly what the retry loop relinks to.
 * Non-blocking by design — an unbacked item dispatches normally, it is just
 * not retryable (same as before this mechanism existed).
 */
async function ensureSignalForItem(
  item: ThinkTankDispatchItem,
  resolvedVerticalId?: string,
): Promise<void> {
  if (item.signalId) return;
  try {
    const { resolveDbVerticalSlug } = await import('../think-tank/verticals');
    const { pickLeastCoveredVertical } = await import('./vertical-resolution');
    const itemDbSlug = resolveDbVerticalSlug(item.verticalSlug);
    const verticalId = item.verticalId ?? resolvedVerticalId
      ?? (itemDbSlug
        ? (await prisma.vertical.findUnique({ where: { slug: itemDbSlug }, select: { id: true } }))?.id
        : undefined)
      ?? (await pickLeastCoveredVertical())?.id;
    if (!verticalId) return;
    // Propagate the resolved vertical — the pipeline call and the hold
    // diagnostic both read item.verticalId, not the worker-local variable.
    item.verticalId = item.verticalId ?? verticalId;
    const title = item.question.slice(0, 500);
    const existing = await prisma.signal.findFirst({
      where: {
        title,
        status: { in: ['NEW', 'HELD'] },
        detectedAt: { gte: new Date(Date.now() - 30 * 86400_000) },
      },
      select: { id: true, sourceIds: true },
    });
    if (existing) {
      item.signalId = existing.id;
      if (existing.sourceIds.length) return;
      await seedTriggeringArticle(item);
      return;
    }
    const meta = item.metadata ?? {};
    const priority = Math.max(55, Math.round(
      Number(meta.priority ?? meta.radarScore ?? meta.confidence ?? 60) || 60,
    ));
    const sig = await prisma.signal.create({
      data: {
        verticalId,
        signalType: String(meta.signalType ?? 'TREND_BREAK'),
        title,
        summary: item.question,
        noveltyScore: 60,
        impactScore: 60,
        confidenceScore: 60,
        urgencyScore: Math.min(100, Number(meta.urgency) || 55),
        priorityScore: priority,
        status: 'NEW',
        sourceIds: [],
      },
      select: { id: true },
    });
    item.signalId = sig.id;
    await seedTriggeringArticle(item);
  } catch {
    // Non-blocking — an unbacked item just isn't lifecycle-tracked.
  }
}

/** Persist the radar topic's triggering article as a Source row and link it
 * on the item's signal — the orchestrator then seeds it into the corpus
 * (seedSourceIds < 8 keeps the scout running). Non-blocking: a seeding
 * failure must not block dispatch. */
async function seedTriggeringArticle(item: ThinkTankDispatchItem): Promise<void> {
  const art = item.metadata?.triggeringArticle as
    | { title?: string; url?: string; source?: string; publishedAt?: string | null; summary?: string | null }
    | undefined;
  if (!art?.url || !item.signalId) return;
  try {
    const dup = await prisma.source.findFirst({ where: { url: art.url }, select: { id: true } });
    const pub = art.publishedAt ? new Date(art.publishedAt) : null;
    const pubOk = pub && !isNaN(pub.getTime()) ? pub : null;
    const src = dup ?? await prisma.source.create({
      data: {
        provider: 'radar-seed',
        type: 'news-article',
        title: (art.title ?? item.question).slice(0, 500),
        abstract: art.summary ?? null,
        url: art.url,
        publishedDate: pubOk,
        year: pubOk ? pubOk.getUTCFullYear() : new Date().getUTCFullYear(),
        language: 'en',
        qualityScore: 40,
        raw: { radarSeed: true, source: art.source ?? null },
      },
      select: { id: true },
    });
    await prisma.signal.update({ where: { id: item.signalId }, data: { sourceIds: { push: src.id } } });
  } catch (err) {
    console.warn('[ThinkTank] triggering-article seed failed (non-blocking):', err instanceof Error ? err.message : err);
  }
}

interface DispatchDurable {
  /** Item keys already finished by a previous attempt — skipped on resume. */
  doneKeys: Set<string>;
  /** Prior-attempt counters — publications already out count toward the
   * cap, attempts already spent count toward maxAttempts. */
  seedCounts: {
    published: number;
    held: number;
    skipped: number;
    failed: number;
    totalCostUsd: number;
    topics: string[];
  };
  /** Fired after each item finishes — caller persists the checkpoint. */
  onItemDone: (key: string, counts: {
    published: number; held: number; skipped: number; failed: number;
    totalCostUsd: number; topics: string[];
  }) => Promise<void> | void;
}

export async function executeDispatchQueue(
  items: ThinkTankDispatchItem[],
  cadence: CadenceState,
  maxExecutions: number,
  dryRun: boolean,
  budgetUsd?: number,
  durable?: DispatchDurable
): Promise<{
  outcomes: ThinkTankDispatchOutcome[];
  published: number;
  held: number;
  skipped: number;
  failed: number;
  totalCostUsd: number;
  topics: string[];
  errors: string[];
  verticalPubCounts: Map<string, number>;
}> {
  const outcomes: ThinkTankDispatchOutcome[] = [];
  const errors: string[] = [];
  const topics: string[] = [...(durable?.seedCounts.topics ?? [])];
  const verticalPubCounts = new Map(cadence.verticalPubCounts);
  let published = durable?.seedCounts.published ?? 0;
  let held = durable?.seedCounts.held ?? 0;
  let skipped = durable?.seedCounts.skipped ?? 0;
  let failed = durable?.seedCounts.failed ?? 0;
  let totalCostUsd = durable?.seedCounts.totalCostUsd ?? 0;
  // Attempts already consumed by prior crashed attempts count toward the cap —
  // an item is never re-run after finishing, regardless of restart count.
  let executed = durable?.doneKeys.size ?? 0;

  // Dispatch timeout must exceed the WHOLE pipeline envelope, not just the
  // main pass: pipeline (65–75min) + regeneration (≤35min) + gate/revision/
  // persist tail. The old 100min cap fired while a healthy regen was still
  // running — the item was counted failed AND the detached persist landed a
  // HELD publication anyway, leaving contradictory state.
  // Free runs are ~2-3x slower: serialized freepool calls + TPM pacing waits
  // + slow free endpoints (~90s/call).
  const freeRun = process.env.NOMOSX_FREE_RUN === '1' || process.env.NOMOSX_FREE_RUN === 'true';
  const DISPATCH_TIMEOUT_MS = freeRun ? 15_600_000 : 7_800_000; // free: 260min | paid: 130min (pipeline ≤75 + regen ≤35 + tail ~15 + buffer)

  // The cycle targets maxExecutions PUBLICATIONS, not attempts: a held or
  // failed candidate does not consume a publication slot — the loop falls
  // through to the next pre-validated candidate. A hard attempt cap
  // (2x target, bounded by pool size) keeps cost bounded — each candidate
  // runs exactly once, no infinite retry.
  const maxAttempts = Math.min(items.length, maxExecutions * 2);
  // Claude §1.2 + plan §4.4: the cap counts subjects that REACHED THE
  // ANALYST (real spend), not launches — an early refusal (corpus quota,
  // thin corpus, thesis gate) frees the slot so replacements are actually
  // engaged. Launches are still bounded (6/cycle) to cap total spend.
  const CYCLE_MAX_NEW_SUBJECTS = Math.max(1, Number(process.env.NOMOSX_CYCLE_MAX_SUBJECTS ?? 3) || 3);
  const CYCLE_MAX_LAUNCHES = Math.max(CYCLE_MAX_NEW_SUBJECTS, Number(process.env.NOMOSX_CYCLE_MAX_LAUNCHES ?? 6) || 6);
  let freshSubjects = 0;   // reached the analyst
  let freshLaunches = 0;   // dispatched (bounded)
  // Sequential-by-default dispatch: a spare candidate only pays when the head
  // item actually failed (published >= maxExecutions stops the loop before the
  // spare launches). Speculative pipelining (PASTE pattern, arXiv 2603.18897)
  // is still available via THINK_TANK_DISPATCH_CONCURRENCY=2..3 for speed-over-
  // spend runs — in-flight items are never cancelled, so every concurrent
  // launch is a guaranteed spend even when the head item publishes.
  const concurrency = Math.max(
    1,
    Math.min(parseInt(process.env.THINK_TANK_DISPATCH_CONCURRENCY ?? "1", 10) || 1, 3),
  );
  if (concurrency > 1) {
    console.log(`[ThinkTank] Dispatch concurrency=${concurrency} — up to ${concurrency} pipelines in flight`);
  }
  let nextIdx = 0;
  let stopAll = false;
  // In-flight spend is invisible to totalCostUsd until an item completes —
  // under concurrency the budget guard could overshoot by up to
  // (concurrency-1) × per-item cost (~$0.5-1.5). Reserve a per-item estimate
  // per in-flight worker so the guard trips BEFORE the overspend.
  let inFlight = 0;
  let v2Routed = 0;      // §6.1: subjects routed to the v2 engine this cycle
  const inFlightReserveUsd = Math.max(0, parseFloat(process.env.THINK_TANK_INFLIGHT_RESERVE_USD ?? '1.5') || 0);
  // Checkpoint writes serialize on a tail promise: concurrent onItemDone
  // calls each snapshot the shared doneKeys set — chaining prevents a
  // last-write-wins race from dropping a completed key.
  let checkpointTail: Promise<void> = Promise.resolve();
  const runWorker = async () => {
    while (!stopAll) {
      // Pull-gate races can overshoot the publication target by at most
      // (concurrency - 1): the gate is a target and every publication still
      // passed the full quality checks.
      if (published >= maxExecutions || executed >= maxAttempts) return;
      const i = nextIdx++;
      if (i >= items.length) return;
      const item = items[i];

      // Claude §1.2: hard cap of 3 NEW subjects per cycle. Held-retry and
      // watch items (retryAttempt set or no forecastQuestion) discharge
      // prior obligations and do not consume the fresh-subject budget —
      // they remain bounded by maxAttempts and the budget guard.
      const isFreshSubject = !!item.forecastQuestion && !item.retryAttempt;
      if (isFreshSubject && (freshSubjects >= CYCLE_MAX_NEW_SUBJECTS || freshLaunches >= CYCLE_MAX_LAUNCHES)) {
        console.log(`[ThinkTank] CYCLE CAP: "${item.question.slice(0, 60)}" — ${freshSubjects} analyst subjects / ${freshLaunches} launches this cycle (caps ${CYCLE_MAX_NEW_SUBJECTS}/${CYCLE_MAX_LAUNCHES}), skipped`);
        skipped++;
        continue;
      }
      // Capture the durable key BEFORE ensureSignalForItem can assign a
      // signalId mid-flight — otherwise the done-check key (question) and the
      // completion key (signalId) diverge and a crash-resume re-dispatches.
      const itemKey = dispatchItemKey(item);
      // Durable resume — item already finished by a previous (crashed) attempt.
      if (durable?.doneKeys.has(itemKey)) continue;

    // Resolve vertical for capacity gate
    let verticalId = item.verticalId;
    if (!verticalId && item.verticalSlug) {
      const { resolveDbVerticalSlug } = await import('../think-tank/verticals');
      const dbSlug = resolveDbVerticalSlug(item.verticalSlug);
      const v = dbSlug
        ? await prisma.vertical.findUnique({
            where: { slug: dbSlug },
            select: { id: true, config: true },
          })
        : null;
      verticalId = v?.id;
      if (v && !verticalHasCapacity(v.id, v.config, verticalPubCounts)) {
        skipped++;
        continue;
      }
    } else if (verticalId) {
      const v = await prisma.vertical.findUnique({
        where: { id: verticalId },
        select: { id: true, config: true },
      });
      if (v && !verticalHasCapacity(v.id, v.config, verticalPubCounts)) {
        skipped++;
        continue;
      }
    }

    const source = item.strategy === "breaking" ? "auto-scan" : "generate-briefs";

    // Cumulative budget guard — stop dispatching if we've exceeded the budget,
    // counting each in-flight item's reserved spend (it is not yet in
    // totalCostUsd and cannot be cancelled mid-pipeline).
    if (budgetUsd && totalCostUsd + inFlight * inFlightReserveUsd >= budgetUsd) {
      console.log(`[ThinkTank] Budget exhausted ($${totalCostUsd.toFixed(4)} >= $${budgetUsd}) — skipping remaining ${items.length - i} item(s)`);
      skipped += items.length - i;
      stopAll = true;
      return;
    }

    // Global budget gate — check monthly/daily caps before each dispatch
    try {
      const { checkBudgetGate } = await import('./budget-manager');
      const gate = await checkBudgetGate();
      if (gate === 'stop') {
        console.log(`[ThinkTank] Global budget cap exceeded — skipping remaining ${items.length - i} item(s)`);
        skipped += items.length - i;
        stopAll = true;
        return;
      }
      if (gate === 'throttle' && executed >= 1) {
        console.log(`[ThinkTank] Budget critical — throttling (1 dispatch max this cycle)`);
        skipped += items.length - i;
        stopAll = true;
        return;
      }
    } catch (budgetErr) {
      // Non-blocking — don't fail the cycle if budget check fails
      errors.push('Budget verification unavailable — remaining dispatches stopped');
      stopAll = true;
      return;
    }

    // Adaptive trust: signals already pre-validated by radar/editorial — lower threshold
    // Niche domains also get lower threshold (fewer sources exist but can still be valid)
    const nicheDomains = ['cognitive-science', 'bioethics', 'complexity-science', 'urban-studies', 'development-economics'];
    const isNiche = item.domain && nicheDomains.includes(item.domain);
    const adaptiveTrust = isNiche ? 55 : 60;

    // Signal backing — placed AFTER every skip guard (capacity, cumulative
    // and global budget) so a stopped item never leaves an orphan NEW signal.
    // The completion block keys every lifecycle transition (HELD diagnostic,
    // PUBLISHED resolution, REJECTED duplicate) on item.signalId. Radar items
    // carry none; without this a held item produced no Signal row and no
    // EditorialDecision — the retry loop could never re-collect it (proven by
    // the S33 live run: HELD pub persisted, zero signal, zero decision).
    await ensureSignalForItem(item, verticalId);

    // ── Reserve-first dispatch ─────────────────────────────────
    // Validated artifacts land in a reserve (READY, unpublished) and slots
    // consume them. Order per slot:
    //   0. Topic-matched release — a certified artifact on this question
    //      already exists → publish it for $0 (idempotent via slotKey).
    //   1. Full pipeline with delivery:'reserve' — a validated artifact is
    //      certified into the reserve instead of publishing directly.
    //   2. Immediate release of that artifact into this slot.
    //   3. On hold/failure — drain ANY fresh validated stock: the cycle's
    //      publication slot is filled by another ready dossier while this
    //      item's signal stays open for a later attempt.
    // The slot key is stable per item across worker reclaims — a retry sees
    // the prior release (skipped_duplicate) instead of double-publishing.
    const slotKey = `slot:${item.signalId ?? createHash('sha1').update(item.question).digest('hex')}`;
    const release = (publicationId?: string, matchTopic = true) =>
      withExecutionDeadline(DISPATCH_TIMEOUT_MS, 'releaseFromReserve', () =>
        runAndPublishInquiry({
          question: matchTopic ? item.question : '',
          verticalId,
          releaseFromReserve: { slotKey, publicationId },
          source,
          dryRun,
          metadata: { strategy: item.strategy, reserveRelease: true },
        }),
      ).catch((err: unknown) => {
        assertExecutionActive();
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[ThinkTank] Reserve release failed: ${message}`);
        return {
          status: "failed" as const,
          trustScore: 0, qualityScore: 0, wordCount: 0, costUsd: 0,
          durationMs: 0, error: message,
        };
      });

    let topicMatched = false;
    let result = await release();
    let pipelineCostUsd = result.costUsd;
    if (result.status === 'published') {
      topicMatched = true;
      console.log(`[ThinkTank] Slot filled from reserve: ${result.publicationId} (topic-matched, $0)`);
    }

    if (result.status === 'failed' || result.status === 'skipped_dry_run') {
      // ── Topic viability probe ──
      // Before paying for a full inquiry, check the topic has retrievable
      // surface area at all. Conservative threshold + fail-open: only a
      // near-zero footprint everywhere skips the funnel. Skipped items are
      // re-evaluated next cycle — coverage can appear later.
      // NODE_ENV=test guard: unit tests mock the orchestrator to 'failed',
      // which would otherwise trigger live feed/API calls here.
      if (process.env.NOMOSX_VIABILITY_PROBE !== '0' && process.env.NODE_ENV !== 'test') {
        try {
          const { probeTopicViability } = await import('./topic-viability');
          // Primary surface = the subject question (what the funnel actually
          // scouts); the forecastQuestion's verification vocabulary is an
          // alternate surface, not the primary one — probing it alone skips
          // gate-passed topics with a real footprint.
          const target = item.question;
          const probe = await probeTopicViability(item.question, item.forecastQuestion?.trim() || undefined);
          console.log(`[ThinkTank] VIABILITY "${target.slice(0, 60)}": relevant=${probe.relevant} (raw oa=${probe.raw.openAlex} cr=${probe.raw.crossref} tt=${probe.raw.thinkTanks} terms=${probe.terms.join(',')}) ${probe.durationMs}ms${probe.error ? ` err=${probe.error.slice(0, 80)}` : ''}`);
          if (!probe.viable) {
            skipped++;
            console.log(`[ThinkTank] SKIPPED low-surface topic (${probe.relevant} relevant hits < ${probe.threshold}): "${item.question.slice(0, 80)}"`);
            continue;
          }
        } catch (probeErr) {
          // Fail-open — a broken probe must never block dispatch.
          console.warn(`[ThinkTank] Viability probe failed (proceeding): ${probeErr instanceof Error ? probeErr.message : probeErr}`);
        }
      }
      // No usable stock for this topic — produce one. Attempt consumed at
      // launch (all skip checks passed); under concurrency this keeps the
      // pull-gate accurate. A $0 reserve release never consumes an attempt.
      executed++;
      if (isFreshSubject) freshLaunches++;
      inFlight++;
      assertExecutionActive();
      // Pre-generate the pipeline executionId: when the dispatch timeout
      // fires, the inner pipeline keeps unwinding as a zombie and its FATAL
      // catch eventually persists steps.totalCostUsd — the id lets the catch
      // below recover the real spend instead of reporting $0 to the budget.
      const itemExecutionId = randomUUID();
      // v2 progressive cutover (§6.1): the first N fresh subjects per cycle
      // run the new engine instead of the v1 pipeline. Off by default until
      // the frozen-set gate (≥8/10 publishable) passes.
      const v2Budget = Number(process.env.NOMOSX_V2_SUBJECTS ?? 0);
      const routeV2 = isFreshSubject && !!item.forecastQuestion && v2Routed < v2Budget
        ? (v2Routed++, true) : false;
      result = routeV2
        ? await withExecutionDeadline(DISPATCH_TIMEOUT_MS, 'runV2Subject', async () => {
            const { runV2Subject } = await import('../v2/pipeline');
            const r = await runV2Subject(item, itemExecutionId);
            return r as unknown as InquiryPublishResult;
          }).catch((err: unknown) => ({
            status: 'failed' as const, trustScore: 0, qualityScore: 0, wordCount: 0,
            costUsd: 0, durationMs: DISPATCH_TIMEOUT_MS, error: err instanceof Error ? err.message : String(err),
          }) as InquiryPublishResult)
        : await withExecutionDeadline(DISPATCH_TIMEOUT_MS, 'runAndPublishInquiry', () =>
        runAndPublishInquiry({
          question: item.question,
          depth: item.depth,
          domain: item.domain,
          verticalId: item.verticalId,
          verticalSlug: item.verticalSlug,
          signalId: item.signalId,
          source,
          dryRun,
          delivery: 'reserve',
          requireResearcherSignOff: item.requireResearcherSignOff,
          minTrustScore: adaptiveTrust,
          // HELD-retry: the prior attempt produced a HELD publication with the
          // same normalized title — dedup would skip the retry as a duplicate.
          // The held artifact was never published; bypass both title and
          // briefId dedup so the corrected analysis gets evaluated.
          skipDuplicateCheck: item.retryAttempt != null,
          pipelineOptions: {
            ...(item.priorFailureFeedback
              ? { priorFailureFeedback: item.priorFailureFeedback }
              : {}),
            ...(item.priorEvidenceQueries?.length
              ? { priorEvidenceQueries: item.priorEvidenceQueries }
              : {}),
            // P0-A: the verified forecast question drives questionSpec,
            // the swarm question ballot and the published thesis.
            ...(item.forecastQuestion ? { forecastQuestion: item.forecastQuestion } : {}),
            executionId: itemExecutionId,
          },
          metadata: { strategy: item.strategy, ...item.metadata },
        }),
      ).catch(async (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[ThinkTank] Dispatch item timed out or failed: ${message}`);
        // Recover spend from the PipelineRun row — the zombie's catch writes
        // steps.totalCostUsd while unwinding; give it a moment, then read.
        let costUsd = typeof (err as any)?.costUsd === 'number' && Number.isFinite((err as any).costUsd)
          ? Math.max(0, (err as any).costUsd) : 0;
        if (/timed out/i.test(message) || getExecutionSignal()?.aborted) stopAll = true;
        if (costUsd <= 0) {
          try {
            costUsd = await prisma.pipelineRun.findUnique({
              where: { id: itemExecutionId },
              select: { steps: true },
            }).then(r => {
              const t = (r?.steps as Record<string, unknown> | null)?.totalCostUsd;
              return typeof t === 'number' ? t : 0;
            });
          } catch { /* best-effort — never mask the real failure */ }
          if (costUsd <= 0) {
            console.warn(`[ThinkTank] Could not recover spend for timed-out run ${itemExecutionId} — cycle cost may be under-counted`);
          }
        }
        return {
          status: "failed" as const,
          trustScore: 0,
          qualityScore: 0,
          wordCount: 0,
          costUsd,
          durationMs: DISPATCH_TIMEOUT_MS,
          error: message,
        };
      });
      // The release result below replaces `result` — bank the pipeline's spend
      // now or the cycle's cost accounting would report a $0 run.
      pipelineCostUsd += result.costUsd;

      // Plan §4.4 — the subject cap counts runs that reached the analyst.
      // An early refusal (corpus quota, thin corpus, thesis gate) frees the
      // slot for a replacement; everything else consumed real analyst spend.
      if (isFreshSubject) {
        let reachedAnalyst = result.status !== 'failed';
        if (!reachedAnalyst) {
          try {
            const row = await prisma.pipelineRun.findUnique({
              where: { id: itemExecutionId },
              select: { steps: true },
            });
            const steps = (row?.steps ?? {}) as Record<string, unknown>;
            const refusal = (steps.structuredRefusal as { reason?: string } | undefined)?.reason ?? '';
            reachedAnalyst = !refusal;
            if (!reachedAnalyst) {
              console.log(`[ThinkTank] EARLY REFUSAL (no analyst spend): ${refusal.slice(0, 100)} — slot freed for a replacement`);
            }
          } catch { reachedAnalyst = true; /* read failed — count conservatively */ }
        }
        if (reachedAnalyst) freshSubjects++;
      }

      // Freshly certified → release it into this slot (topic-faithful).
      if (result.status === 'ready' && result.publicationId) {
        const rel = await release(result.publicationId);
        pipelineCostUsd += rel.costUsd;
        if (rel.status === 'published') { result = rel; topicMatched = true; }
        else if (rel.status !== 'failed') result = rel;
      }

      // Cadence guarantee — the slot still publishes if ANY fresh validated
      // artifact is in reserve, even on another topic. This item's signal is
      // NOT resolved by a cross-topic release (checked via result.signalId).
      if (!stopAll && (result.status === 'held' || result.status === 'failed' ||
          result.status === 'draft' || result.status === 'review' || result.status === 'ready')) {
        const drained = await release(undefined, false);
        pipelineCostUsd += drained.costUsd;
        if (drained.status === 'published') {
          console.log(`[ThinkTank] Slot filled from reserve: ${drained.publicationId} (cross-topic drain — item signal stays open)`);
          result = drained;
        }
      }
    }

    outcomes.push({ item, result });
    totalCostUsd += pipelineCostUsd;
    inFlight--;

    // Record spend to global budget tracker
    const spentUsd = pipelineCostUsd;
    if (spentUsd > 0) {
      const { recordSpend } = await import('./budget-manager');
      try {
        await recordSpend(spentUsd, 'pipeline', item.question.slice(0, 60));
      } catch (err) {
        stopAll = true;
        throw err;
      }
    }
    assertExecutionActive();

    if (result.status === "published") {
      published++;
      topics.push(item.question);
      if (verticalId) {
        verticalPubCounts.set(verticalId, (verticalPubCounts.get(verticalId) || 0) + 1);
      }
      // Resolve the item's signal only when the published artifact actually
      // covers it: the publication carries this signalId, or the release was
      // explicitly topic-matched to this item's question. A cross-topic
      // reserve drain fills the slot but leaves the signal open.
      if (item.signalId && (result.signalId === item.signalId || topicMatched)) {
        await prisma.signal
          .update({ where: { id: item.signalId }, data: { status: "PUBLISHED" } })
          .catch(() => undefined);
      }
    } else if (result.status === "skipped_duplicate") {
      skipped++;
      // Duplicate = terminal, NOT held — the topic is already covered by a
      // published artifact, so there is nothing to repair. HELD would put the
      // signal back into the retry pool, where it would pay a full pipeline
      // run to produce a real duplicate (retries bypass dedup). REJECTED
      // exits the pool; the REJECT decision keeps the audit trail.
      if (item.signalId) {
        await prisma.signal
          .update({ where: { id: item.signalId }, data: { status: "REJECTED" } })
          .catch(() => undefined);
        try {
          const vId = item.verticalId
            ?? (await prisma.signal.findUnique({ where: { id: item.signalId }, select: { verticalId: true } }))?.verticalId;
          if (vId) await prisma.editorialDecision.create({
            data: {
              signalId: item.signalId,
              verticalId: vId,
              decision: 'REJECT',
              reasons: [`duplicate of ${result.duplicateOf ?? 'existing publication'} — topic already covered`],
              checks: { terminal: 'duplicate' },
            },
          });
        } catch { /* non-blocking */ }
      }
    } else if (result.status === "skipped_dry_run") {
      skipped++;
      // Dry run — don't change signal status
    } else if (result.status === "failed") {
      failed++;
      errors.push(`"${item.question.slice(0, 40)}": ${result.error ?? "unknown"}`);
      // Deterministic query-validation rejects can NEVER succeed — HELD
      // would burn both retry slots re-paying a full pipeline for the same
      // doomed input. Terminal REJECT, same taxonomy as duplicates.
      const permanentReject = /Query too short|Query too vague|Query is not a research question/i.test(result.error ?? '');
      if (permanentReject && item.signalId) {
        await prisma.signal
          .update({ where: { id: item.signalId }, data: { status: "REJECTED" } })
          .catch(() => undefined);
        try {
          const vId = item.verticalId
            ?? (await prisma.signal.findUnique({ where: { id: item.signalId }, select: { verticalId: true } }))?.verticalId;
          if (vId) await prisma.editorialDecision.create({
            data: {
              signalId: item.signalId,
              verticalId: vId,
              decision: 'REJECT',
              reasons: [`permanent query rejection: ${(result.error ?? '').slice(0, 200)}`],
              checks: { terminal: 'query_validation' },
            },
          });
        } catch { /* non-blocking */ }
      // A crash-failed signal is also held — and the HOLD decision MUST be
      // persisted here too: the held-retry collection bounds retries by the
      // count of HOLD decisions. A failure that leaves no decision would be
      // retried forever (count never increments → budget never consumed).
      } else if (item.signalId) {
        await prisma.signal
          .update({ where: { id: item.signalId }, data: { status: "HELD" } })
          .catch(() => undefined);
        await persistHeldDiagnostic(item, result);
      }
    } else {
      held++;
      topics.push(item.question);
      // HELD is NOT terminal — the signal re-enters the dispatch pool after a
      // cooldown (see collectBreakingItems held-retry pass). Persist WHY it
      // held as an EditorialDecision: the retry injects it as
      // priorFailureFeedback — the next attempt corrects the diagnosed defect
      // instead of repeating it blind. The HOLD-decision count on the signal
      // doubles as the retry budget — no schema migration needed.
      if (item.signalId) {
        await prisma.signal
          .update({ where: { id: item.signalId }, data: { status: "HELD" } })
          .catch(() => undefined);
        await persistHeldDiagnostic(item, result);
      }
    }

    // Durable checkpoint — the item is permanently done, record it so a
    // crash/reclaim resumes at the next item instead of re-dispatching.
    // Writes chain on checkpointTail so concurrent completions can't
    // overwrite each other's doneKeys snapshot.
    if (durable) {
      durable.doneKeys.add(itemKey);
      checkpointTail = checkpointTail.then(() =>
        Promise.resolve(
          durable.onItemDone(itemKey, {
            published, held, skipped, failed, totalCostUsd, topics,
          }),
        ),
      );
      await checkpointTail;
    }

    // Throttle between heavy pipeline runs (sequential mode only — workers
    // already stagger naturally under concurrency)
    if (concurrency === 1 && i < items.length - 1) {
      await new Promise((r) => setTimeout(r, 2000));
    }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));

  return { outcomes, published, held, skipped, failed, totalCostUsd, topics, errors, verticalPubCounts };
}

// ─── Main entry ────────────────────────────────────────────────

/**
 * Run one autonomous think-tank cycle.
 * Called by cron routes — never by Studio.
 */
export async function runThinkTankCycle(
  options: ThinkTankCycleOptions
): Promise<ThinkTankCycleResult> {
  if (!isThinkTankEnabled()) throw new Error('Autonomous execution is disabled');
  const { checkBudgetGate } = await import('./budget-manager');
  if (await checkBudgetGate() === 'stop') throw new Error('Think-tank budget unavailable or exhausted');
  const started = Date.now();
  const cadence = await getCadenceState();
  const errors: string[] = [];

  // Hygiene sweep — signals older than the 7d dispatch window can never be
  // picked (collector filters detectedAt >= 7d) and radar dedup only looks
  // back 48-72h. Without this, NEW signals accumulate forever (23K rows/68MB
  // observed on prod, a dominant share of the Neon 512MB budget).
  try {
    const expired = await prisma.signal.updateMany({
      where: { status: "NEW", detectedAt: { lt: new Date(Date.now() - 7 * 86400000) } },
      data: { status: "EXPIRED" },
    });
    if (expired.count > 0) console.log(`[ThinkTank] Expired ${expired.count} stale signal(s) (>7d)`);
    // Telemetry retention: SystemMetric grows unbounded (55K rows/22MB in
    // weeks — the worker writes per poll). 7 days covers any dashboarding
    // horizon; aggregates live in publications/briefs, not raw metrics.
    const pruned = await prisma.systemMetric.deleteMany({
      where: { timestamp: { lt: new Date(Date.now() - 7 * 86400000) } },
    });
    if (pruned.count > 0) console.log(`[ThinkTank] Pruned ${pruned.count} telemetry row(s) (>7d)`);
  } catch { /* hygiene only — never block the cycle */ }

  console.log(
    `[ThinkTank] Cycle mode=${options.mode} cadence=${cadence.remainingSlots}/${cadence.weeklyMax} dryRun=${!!options.dryRun}`
  );

  let items: ThinkTankDispatchItem[] = [];
  let decideCostUsd = 0;
  let phases: Record<string, unknown> | undefined;
  let maxExecutions: number;
  const dispatchBudgetUsd = options.budgetUsd ?? (options.mode === "breaking" ? DEFAULT_BREAKING_BUDGET_USD : undefined);
  const triageBudgetUsd = options.mode === 'weekly' ? Number(process.env.WEEKLY_BUDGET_USD ?? 10) : dispatchBudgetUsd;
  const captureDesk = async (state: 'no_slots' | 'empty_queue' | 'ready', limit: number) => {
    const directory = process.env.NOMOSX_RADAR_WINDOW_DIR;
    if (!directory) return;
    try {
      const { writeDeskSnapshot } = await import('./radar-window');
      const detect = phases?.detect as { windowFile?: string } | undefined;
      await writeDeskSnapshot(directory, {
        state, startedAt: new Date(started).toISOString(), mode: options.mode,
        windowFile: detect?.windowFile ?? null, resumed: !!options.resume?.items.length,
        dryRun: !!options.dryRun, bypassCadence: !!options.bypassCadence,
        cadence: { ...cadence, verticalPubCounts: Object.fromEntries(cadence.verticalPubCounts) },
        triageBudgetUsd, dispatchBudgetUsd: dispatchBudgetUsd ?? null, decideCostUsd, maxExecutions: limit,
        queue: items.map(({ question, forecastQuestion, strategy, signalId, verticalId, retryAttempt, depth }) =>
          ({ question, forecastQuestion, strategy, signalId, verticalId, retryAttempt, depth })),
        doneKeys: options.resume?.doneKeys ?? [],
      });
    } catch (err) {
      console.warn('[ThinkTank] Desk snapshot failed; continuing cycle:', err);
    }
  };
  if (options.mode === "weekly" && cadence.remainingSlots <= 0 && !options.bypassCadence) {
    await captureDesk('no_slots', 0);
    console.log("[ThinkTank] Weekly cadence full — silence is respected");
    return emptyResult(options.mode, cadence, started);
  }

  // Durable resume — a reclaimed job carries its dispatch list; skip the
  // radar/collection phases entirely and resume at the first unfinished item.
  const resume = options.resume;
  if (resume && resume.items.length > 0) {
    items = resume.items;
    maxExecutions = options.maxPublications ?? (options.mode === "breaking" ? DEFAULT_BREAKING_MAX : cadence.remainingSlots);
    if (!options.bypassCadence && options.mode === "breaking") {
      maxExecutions = Math.min(maxExecutions, cadence.remainingSlots);
    }
    console.log(
      `[ThinkTank] Resuming cycle mode=${options.mode} — ${items.length} stored item(s), ${resume.doneKeys.length} already done`
    );
    if (maxExecutions <= 0) {
      await captureDesk('no_slots', 0);
      console.log("[ThinkTank] No slots left on resume — closing cycle");
      return emptyResult(options.mode, cadence, started);
    }
  } else if (options.mode === "breaking") {
    maxExecutions = options.maxPublications ?? DEFAULT_BREAKING_MAX;
    const collected = await collectBreakingItems(
      maxExecutions,
      options.budgetUsd ?? DEFAULT_BREAKING_BUDGET_USD
    );
    items = collected.items;
    decideCostUsd = collected.decideCostUsd;
    phases = collected.phases;
    errors.push(...collected.errors);

    // Breaking scans respect global weekly cadence too (unless bypassed)
    if (!options.bypassCadence) {
      maxExecutions = Math.min(maxExecutions, cadence.remainingSlots);
    }
    if (maxExecutions <= 0) {
      await captureDesk('no_slots', 0);
      console.log("[ThinkTank] No weekly slots left for breaking publish");
      return { ...emptyResult(options.mode, cadence, started), phases, decideCostUsd };
    }
  } else {
    maxExecutions = options.maxPublications ?? cadence.remainingSlots;
    const collected = await collectWeeklyItems(maxExecutions, cadence.verticalPubCounts);
    items = collected.items;
    decideCostUsd = collected.decideCostUsd;
    phases = collected.phases;
    errors.push(...collected.errors);
  }

  if (items.length === 0) {
    await captureDesk('empty_queue', maxExecutions);
    return {
      ...emptyResult(options.mode, cadence, started),
      phases,
      decideCostUsd,
      errors,
    };
  }

  // Zero-cost rehearsal: one publication is enough to exercise every gate,
  // checkpoint and dispatch path — no reason to process the whole queue.
  if (isFreeRun() && maxExecutions > 1) {
    console.log(`[ThinkTank] FREE RUN — clamping maxExecutions ${maxExecutions} → 1`);
    maxExecutions = 1;
  }

  await captureDesk('ready', maxExecutions);
  console.log(`[ThinkTank] Dispatching ${items.length} item(s), max execute=${maxExecutions}`);

  // Durable cycle state — items list + done keys persisted on the Job row so
  // a crashed worker's reclaim resumes mid-dispatch instead of re-running
  // the radar and re-dispatching finished items.
  const doneKeys = new Set<string>(resume?.doneKeys ?? []);
  const writeProgress = async (counts: ThinkTankCycleProgress["counts"]) => {
    await options.onProgress?.({
      items,
      doneKeys: [...doneKeys],
      counts,
      updatedAt: new Date().toISOString(),
    });
  };
  await writeProgress(resume?.counts ?? {
    published: 0, held: 0, skipped: 0, failed: 0, totalCostUsd: 0, topics: [],
  });

  const delegateStart = Date.now();
  const dispatch = await executeDispatchQueue(items, cadence, maxExecutions, !!options.dryRun, dispatchBudgetUsd,
    options.onProgress
      ? {
          doneKeys,
          seedCounts: resume?.counts ?? {
            published: 0, held: 0, skipped: 0, failed: 0, totalCostUsd: 0, topics: [],
          },
          onItemDone: async (_key, counts) => writeProgress(counts),
        }
      : undefined
  );
  const delegateMs = Date.now() - delegateStart;

  if (phases) {
    phases.delegate = { durationMs: delegateMs, published: dispatch.published };
  }

  const result: ThinkTankCycleResult = {
    mode: options.mode,
    success: dispatch.failed === 0,
    durationMs: Date.now() - started,
    cadence: {
      weeklyMax: cadence.weeklyMax,
      publishedThisWeek: cadence.publishedThisWeek + dispatch.published,
      remainingSlots: Math.max(0, cadence.remainingSlots - dispatch.published),
    },
    collected: items.length,
    published: dispatch.published,
    held: dispatch.held,
    skipped: dispatch.skipped,
    failed: dispatch.failed,
    totalCostUsd: dispatch.totalCostUsd + decideCostUsd,
    decideCostUsd,
    outcomes: dispatch.outcomes,
    topics: dispatch.topics,
    errors: [...errors, ...dispatch.errors],
    phases,
  };

  console.log(
    `[ThinkTank] Done mode=${options.mode} published=${result.published} held=${result.held} skipped=${result.skipped} failed=${result.failed} $${result.totalCostUsd.toFixed(4)} ${result.durationMs}ms`
  );

  return result;
}

/** Health snapshot for admin GET endpoints */
export async function getThinkTankStatus() {
  const cadence = await getCadenceState();
  const oneDayAgo = new Date(Date.now() - 86400000);
  const oneWeekAgo = new Date(Date.now() - 7 * 86400000);

  const [signals24h, sources24h, recentPubs, verticals] = await Promise.all([
    prisma.signal.count({ where: { detectedAt: { gte: oneDayAgo } } }),
    prisma.source.count({ where: { createdAt: { gte: oneDayAgo } } }),
    prisma.thinkTankPublication.findMany({
      where: { publishedAt: { gte: oneWeekAgo } },
      select: { type: true },
    }),
    prisma.vertical.findMany({
      where: { isActive: true },
      select: {
        slug: true,
        name: true,
        config: true,
        _count: { select: { signals: true, publications: true } },
      },
    }),
  ]);

  return {
    architecture: "ThinkTankDispatcher → inquiry-orchestrator → inquiry-pipeline",
    schedule: {
      breaking: "2×/day 06:00 & 18:00 UTC (auto-scan)",
      weekly: "Sunday 22:00 UTC + Wednesday 12:00 UTC (generate-briefs)",
      editorialPlan: "Sunday before generate-briefs",
    },
    cadence,
    last24h: { signalsDetected: signals24h, sourcesIngested: sources24h },
    last7d: {
      totalPublications: recentPubs.length,
      byType: {
        article: recentPubs.filter((p) => p.type === "ARTICLE").length,
        memo: recentPubs.filter((p) => p.type === "DECISION_MEMO" || p.type === "EXECUTIVE_BRIEF" || p.type === "RESEARCH_BRIEF" || p.type === "POLICY_NOTE").length,
        strategic: recentPubs.filter((p) => p.type === "STRATEGIC_REPORT" || p.type === "DOSSIER").length,
        summary: recentPubs.filter((p) => p.type === "SUMMARY_BRIEF" || p.type === "UPDATE_NOTE" || p.type === "DATA_NOTE").length,
      },
    },
    verticals: verticals.map((v) => ({
      slug: v.slug,
      name: v.name,
      lastScannedAt: (v.config as { lastScannedAt?: string } | null)?.lastScannedAt ?? null,
      totalSignals: v._count.signals,
      totalPubs: v._count.publications,
    })),
  };
}
