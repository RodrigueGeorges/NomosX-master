/**
 * Inquiry Orchestrator — Publication funnel (shared infrastructure)
 * ───────────────────────────────────────────────────────────────────
 *
 * PRODUCT HIERARCHY:
 *   PRIMARY  → ThinkTankDispatcher (autonomous crons)
 *   ADD-ON   → Studio — on-demand, quota-based
 *
 * Flow: VALIDATE → RUN (inquiry-pipeline) → GATE → PERSIST
 * All paths MUST use runAndPublishInquiry().
 */

import { isFreeRun } from '../free-run';
import type { Prisma } from "@prisma/client";
import { randomUUID } from 'node:crypto';
import { certifyForReserve, releaseReservedPublication } from './publication-reserve';
import { prisma, withDbRetry } from "@/lib/db";
import { assertExecutionActive, getExecutionDeadlineAt, getExecutionSignal, withExecutionDeadline, withExecutionDetached } from '@/lib/worker/execution-scope';
import {
  runInquiryPipeline,
  type InquiryPipelineResult,
  type RunInquiryPipelineInput,
} from "./inquiry-pipeline";
import {
  normalizeTopicKey,
  countWordsHtml,
  depthToPublicationType,
  extractPipelineScores,
  getCompletedAdversarialEvaluation,
  getPipelineCostUsd,
  isModerateTierEligible,
} from "./inquiry-funnel-utils";
import { evaluatePublicationGate, type PublicationGateResult, type PublicationGateInput } from "./publication-gate";
import { recordDegradedStep } from "./degraded-steps";
import { captureInputSync } from "./frozen-inputs";
import { toJsonSafe, stripPgUnsafeControls } from "@/lib/json-safe";
import { evaluatePublicationReadiness } from "@/lib/publication-visibility";
import { requestResearcherSignOff, type SignOffResult } from "./researcher-ownership";
import { buildForesightPersistPayload, persistForesightRun, type ForesightBundle } from "@/lib/foresight";
import type { Inquiry, InquiryDepth } from "@/lib/types/inquiry";
import type { Providers, StrategicPipelineOptions } from "./pipeline-v2";

// ─── Request / Response ──────────────────────────────────────

export type InquiryPublishSource =
  | "auto-scan"
  | "generate-briefs"
  | "studio"
  | "auto-publisher"
  | "manual"
  | "replay";

export type InquiryPublishStatus =
  | "published"
  | "ready"
  | "held"
  | "draft"
  | "review"
  | "failed"
  | "skipped_duplicate"
  | "skipped_dry_run";

export interface InquiryPublishRequest {
  question: string;
  delivery?: 'immediate' | 'reserve';
  releaseFromReserve?: { slotKey: string; publicationId?: string };
  depth?: InquiryDepth;
  domain?: string;
  verticalId?: string;
  verticalSlug?: string;
  /** Link publication to originating signal */
  signalId?: string;
  providers?: Providers;
  perProvider?: number;
  pipelineOptions?: StrategicPipelineOptions;
  source: InquiryPublishSource;
  metadata?: Record<string, unknown>;
  dryRun?: boolean;
  requireResearcherSignOff?: boolean;
  minTrustScore?: number;
  /** Bypass title/brief dedup (admin / forced re-run) */
  skipDuplicateCheck?: boolean;
  /** Pre-seeded source IDs (from Signal or prior scout) */
  seedSourceIds?: string[];
}

export interface InquiryPublishResult {
  status: InquiryPublishStatus;
  inquiry?: Inquiry;
  briefId?: string;
  publicationId?: string;
  publicId?: string;
  /** Signal the published artifact is attached to — a reserve release may
   * serve a publication owned by a DIFFERENT signal than the dispatch item. */
  signalId?: string | null;
  trustScore: number;
  qualityScore: number;
  wordCount: number;
  costUsd: number;
  durationMs: number;
  gate?: PublicationGateResult;
  readinessOk?: boolean;
  error?: string;
  duplicateOf?: string;
  pipeline?: InquiryPipelineResult;
}

// ─── Dedup & resolve ─────────────────────────────────────────

async function findPublicationByBriefId(
  briefId: string
): Promise<{ id: string; publicId: string | null } | null> {
  try {
    console.log(`[InquiryOrchestrator] Post-pipeline dedup check for brief=${briefId}...`);
    const match = await withDbRetry(() =>
      prisma.thinkTankPublication.findFirst({
        where: {
          criticalLoopResult: {
            path: ["briefId"],
            equals: briefId,
          },
        },
        select: { id: true, publicId: true },
        orderBy: { createdAt: "desc" },
      })
    );
    console.log(`[InquiryOrchestrator] Dedup check complete: ${match ? `found ${match.id}` : 'no match'}`);
    return match;
  } catch (err) {
    console.warn(`[InquiryOrchestrator] Dedup check failed (continuing):`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

async function findRecentDuplicateTitle(question: string, withinHours = 168): Promise<string | null> {
  const key = normalizeTopicKey(question);
  if (key.length < 10) return null;

  const since = new Date(Date.now() - withinHours * 3600000);
  const recent = await prisma.thinkTankPublication.findMany({
    where: {
      createdAt: { gte: since },
      status: { in: ["PUBLISHED", "HELD", "DRAFT", "READY"] },
    },
    select: { id: true, title: true },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return recent.find((p) => normalizeTopicKey(p.title) === key)?.id ?? null;
}

async function resolveVertical(
  verticalId?: string,
  verticalSlug?: string
): Promise<{ id: string; slug: string; config?: unknown } | null> {
  const { resolveVerticalRecord } = await import('./vertical-resolution');
  return resolveVerticalRecord(verticalId, verticalSlug);
}

function mergePipelineOptions(req: InquiryPublishRequest): StrategicPipelineOptions {
  return {
    ...req.pipelineOptions,
    providers: req.providers ?? req.pipelineOptions?.providers,
    perProvider: req.perProvider ?? req.pipelineOptions?.perProvider,
  };
}

/**
 * Render the calibration badge into the artifact itself. The moderate tier
 * publishes a defended position on a thinner evidence base — the reader must
 * see that on the page, not just in publication metadata. Injected right
 * after <body> when present, prepended otherwise. `data-no-cite` keeps it
 * out of citation extraction.
 */
function injectModerateConfidenceBanner(html: string, trustScore: number, threshold: number): string {
  const banner =
    `<div class="nx-confidence-notice" data-no-cite style="background:#fff3cd;border:1px solid #ffc107;border-radius:8px;padding:12px 16px;margin:16px 0;font-size:0.9em;color:#856404;">` +
    `<strong>Preliminary assessment — moderate confidence.</strong> ` +
    `The evidence supports a defended position, but the composite confidence (${trustScore}/100) sits below our ${threshold}-point publication bar. ` +
    `The analysis is calibrated accordingly; treat magnitude and timing claims as provisional.</div>`;
  const bodyMatch = /<body[^>]*>/i.exec(html);
  if (bodyMatch) {
    const at = bodyMatch.index + bodyMatch[0].length;
    return html.slice(0, at) + banner + html.slice(at);
  }
  return banner + html;
}

function resolveDbStatus(status: InquiryPublishStatus): string {
  if (status === "ready") return "READY";
  if (status === "published") return "PUBLISHED";
  if (status === "draft") return "DRAFT";
  return "HELD";
}

function failResult(
  started: number,
  error: string,
  partial?: Partial<InquiryPublishResult>
): InquiryPublishResult {
  return {
    status: "failed",
    trustScore: 0,
    qualityScore: 0,
    wordCount: 0,
    costUsd: 0,
    durationMs: Date.now() - started,
    error,
    ...partial,
  };
}

// ─── Main funnel ─────────────────────────────────────────────

/**
 * Recover a pipeline result from persisted state after a runPipeline timeout.
 * The timeout rejects the promise but does not cancel the in-flight work —
 * the publisher may still save the brief seconds later, with complete
 * evaluator stats in PipelineRun.steps. Poll briefly for that artifact;
 * refuse to salvage if no verdict-bearing evaluator ran (nothing to trust).
 */
export async function salvageTimedOutPipeline(
  question: string,
  started: number,
  depth: InquiryDepth,
  maxWaitMs = 600_000,
  executionId?: string,
): Promise<InquiryPipelineResult | null> {
  // The timeout rejects the AWAIT, not the pipeline — the run keeps executing
  // its tail (DA, publisher save) in the background and only persists the
  // brief + stats minutes later. A 90s poll misses it every time; poll until
  // the run row is finished or a brief with verdict-bearing evals appears,
  // up to `maxWaitMs` (10min default for main pipelines, shorter for regen).
  if (!executionId) return null;
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (getExecutionSignal()?.aborted) return null;
    try {
      const brief = await prisma.brief.findFirst({
        where: { question, pipelineRunId: executionId, createdAt: { gte: new Date(started) }, html: { not: "" } },
        orderBy: { createdAt: "desc" },
      });
      if (brief?.pipelineRunId) {
        const run = await prisma.pipelineRun.findUnique({ where: { id: brief.pipelineRunId } });
        const lineage0 = (brief.lineage as Record<string, unknown> | null) ?? {};
        // v13 post-mortem: a recovery snapshot brief is written BEFORE the
        // prose cleanup precisely so a timeout here leaves a complete
        // artifact. The run will NEVER finish (the deadline killed it), so
        // waiting on finishedAt is a guaranteed 10-minute stall into
        // failResult — the exact loss this snapshot exists to prevent. Its
        // lineage IS the full stats bag at snapshot time: use it directly.
        const isRecovery = (lineage0 as any)?.recoverySnapshot?.recoverable === true;
        const stats = isRecovery
          ? lineage0
          : ((run?.steps as Record<string, unknown> | null) ?? {});
        const runFinished = !!run?.finishedAt;
        const hasVerdictEvals = !!(stats.devilsAdvocate || stats.critic);
        if (!isRecovery && (!runFinished || !hasVerdictEvals)) {
          // Pipeline tail still running — keep polling rather than judging an
          // artifact whose evaluators haven't reported yet.
          console.log(`[InquiryOrchestrator] SALVAGE: brief found but run not finished/unevaluated — waiting (finished=${runFinished}, evals=${hasVerdictEvals})`);
          await new Promise((r) => setTimeout(r, 15_000));
          continue;
        }
        if (isRecovery) {
          console.log(`[InquiryOrchestrator] SALVAGE: recovery snapshot brief ${brief.id} — artifact recoverable by design, gating it as held`);
        }
        const lineage = (brief.lineage as Record<string, unknown> | null) ?? stats;
        // Require at least one verdict-bearing evaluation — salvaging an
        // artifact nobody judged would bypass the very gates this fixes.
        if (stats.devilsAdvocate || stats.critic) {
          const sourceIds = (brief.sources as string[] | null) ?? [];
          const sourceRows = sourceIds.length
            ? await prisma.source.findMany({
                where: { id: { in: sourceIds } },
                select: { id: true, title: true, provider: true, authors: { include: { author: true } } },
              })
            : [];
          const scores = extractPipelineScores(stats, lineage, {
            trustScore: brief.trustScore ?? null,
            qualityScore: brief.qualityScore ?? null,
          });
          const inquiry = {
            id: brief.id,
            slug: brief.publicId ?? `salvage-${brief.id}`,
            title: String((lineage.analysis as { title?: unknown } | undefined)?.title ?? question),
            question,
            depth,
            status: "reviewing",
            sections: [],
            sources: sourceIds.map(id => {
              const s = sourceRows.find(row => row.id === id);
              return { id, title: s?.title ?? 'Source unavailable', provider: s?.provider ?? 'unknown', authors: s?.authors ?? [] };
            }),
            publishedAt: brief.createdAt,
            updatedAt: brief.updatedAt,
          } as unknown as Inquiry;
          return {
            inquiry,
            briefId: brief.id,
            pipelineRunId: brief.pipelineRunId ?? undefined,
            html: brief.html ?? "",
            stats: { ...stats, salvagedAfterTimeout: true },
            lineage,
            trustScore: scores.trustScore,
            qualityScore: scores.qualityScore,
            // depth→format mirrors depthToPipelineFormat: standard runs the
            // memo pipeline, deep/strategic map to brief/strategic.
            format: depth === "strategic" ? "strategic" : depth === "standard" ? "memo" : "brief",
            readerClaims: undefined,
          };
        }
      }
    } catch (salvageErr) {
      // transient DB error — keep polling until deadline
      console.warn('[InquiryOrchestrator] SALVAGE poll error (debug):', (salvageErr as Error)?.message ?? salvageErr);
    }
    await new Promise((r) => setTimeout(r, 7500));
  }
  return null;
}

export async function runAndPublishInquiry(
  req: InquiryPublishRequest
): Promise<InquiryPublishResult> {
  const started = Date.now();
  const depth = req.depth ?? "standard";
  const question = req.question.trim();

  if (req.releaseFromReserve) {
    if (req.dryRun) return { ...failResult(started, 'Reserve release dry run'), status: 'skipped_dry_run' };
    const released = await releaseReservedPublication({ ...req.releaseFromReserve, question: question || undefined, verticalId: req.verticalId });
    if (!released) return failResult(started, 'No fresh validated publication available in reserve');
    const p = released.publication;
    return {
      status: released.alreadyReleased ? 'skipped_duplicate' : 'published',
      publicationId: p.id, publicId: p.publicId ?? undefined, signalId: p.signalId,
      trustScore: p.trustScore, qualityScore: p.qualityScore, wordCount: p.wordCount,
      costUsd: 0, durationMs: Date.now() - started, readinessOk: true,
    };
  }

  if (question.length < 10) {
    return failResult(started, "Question too short (min 10 chars)");
  }

  // 1. Resolve vertical BEFORE pipeline (fail fast — avoid LLM cost)
  const vertical = await resolveVertical(req.verticalId, req.verticalSlug);
  if (!vertical) {
    return failResult(started, "No active vertical found");
  }

  // 2. Pre-flight dedup
  if (!req.skipDuplicateCheck) {
    const titleDup = await findRecentDuplicateTitle(question);
    if (titleDup) {
      console.log(`[InquiryOrchestrator] Skipping duplicate topic → pub ${titleDup}`);
      return {
        status: "skipped_duplicate",
        publicationId: titleDup,
        duplicateOf: titleDup,
        trustScore: 0,
        qualityScore: 0,
        wordCount: 0,
        costUsd: 0,
        durationMs: Date.now() - started,
        error: "Duplicate topic within cadence window",
      };
    }
  }

  if (req.dryRun) {
    return {
      status: "skipped_dry_run",
      trustScore: 0,
      qualityScore: 0,
      wordCount: 0,
      costUsd: 0,
      durationMs: Date.now() - started,
    };
  }

  console.log(
    `[InquiryOrchestrator] RUN depth=${depth} source=${req.source} vertical=${vertical.slug} q="${question.slice(0, 72)}..."`
  );

  // Publication language — the vertical's preferredLanguage ('en'|'fr') is the
  // consolidation target: sources arrive in any language and the analyst
  // writes all output fields in this language. Persisted on the publication
  // row so /fr/ translations stay consistent.
  const verticalLang = (vertical.config as any)?.preferredLanguage;
  const pubLang: 'en' | 'fr' = verticalLang === 'fr' ? 'fr' : 'en';

  // 3. Pipeline
  let pipeline: InquiryPipelineResult;
  // A caller-supplied executionId (dispatcher) wins so the outer scope can
  // reconcile spend from PipelineRun.steps when it kills this call mid-flight.
  const executionId = req.pipelineOptions?.executionId ?? randomUUID();
  let seedSourceIds = req.seedSourceIds;
  // HELD-retry: do NOT seed from the signal — ≥8 seeds skip the scout
  // entirely, which would rerun on the exact corpus that already failed.
  // A retry must scout fresh: new evidence may exist after the cooldown, and
  // the priorFailureFeedback targets what the analysis must do differently.
  const isHeldRetry = req.metadata?.heldRetry === true;
  if (!seedSourceIds?.length && req.signalId && !isHeldRetry) {
    const signal = await prisma.signal.findUnique({
      where: { id: req.signalId },
      select: { sourceIds: true },
    });
    if (signal?.sourceIds?.length) seedSourceIds = signal.sourceIds;
  }

  try {
    pipeline = await runInquiryPipeline({
      question,
      depth,
      domain: req.domain,
      pipelineOptions: { ...mergePipelineOptions(req), executionId, publicationLanguage: pubLang },
      seedSourceIds,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[InquiryOrchestrator] Pipeline failed:`, message);
    // Cross-instance duplicate guard: a parallel run of the same question is
    // already in flight — this is a skip, not a failure. Reporting 'failed'
    // would feed the retry/held machinery and re-spawn the duplicate.
    if ((err as Error)?.name === 'DuplicateRunError') {
      console.log(`[InquiryOrchestrator] DUPLICATE: ${message.slice(0, 140)}`);
      return { ...failResult(started, message), status: 'skipped_duplicate' as const };
    }
    // Producer content-filter refusal (directive 2026-12-21): the pinned
    // producer refused even the trimmed-corpus retry. Distinct terminal
    // status, never a retry-on-same-corpus — and the removed sources are
    // reported, since they are the measurable cause.
    if ((err as Error)?.name === 'ProducerRefusedError') {
      const removed = ((err as { removedSources?: Array<{ id?: string; title?: string }> }).removedSources ?? [])
        .map(s => s.title ?? s.id ?? '?');
      console.error(`[InquiryOrchestrator] PRODUCER_REFUSED: content filter held after trim-retry — removed sources: ${removed.join(' | ').slice(0, 400)}`);
      const fr = failResult(started, `producer_refused: ${message.slice(0, 300)}`);
      return { ...fr, failureClass: 'producer_refused', removedSources: removed } as typeof fr & { failureClass: string; removedSources: string[] };
    }
    // Timeout-after-publish salvage: the per-format cap can fire while the
    // non-critical tail (knowledge graph, learning loop, hero image) still
    // runs — but the brief + full evaluator stats may already be persisted.
    // Discarding that artifact burns the whole spend; instead, recover the
    // persisted brief and run the identical gate on it. Only timeouts are
    // salvageable — a real pipeline failure produces no trustworthy artifact.
    // Spend incurred before the failure is attached by runPipelineCore —
    // bank it in the result or a crashed pipeline reports $0 to the budget.
    let spentUsd = typeof (err as any)?.costUsd === 'number' ? (err as any).costUsd : 0;
    if (message.includes("timed out")) {
      const salvaged = await salvageTimedOutPipeline(question, started, depth, 600_000, executionId);
      if (salvaged) {
        console.log(`[InquiryOrchestrator] SALVAGE: brief ${salvaged.briefId} persisted before/around timeout — running gate on persisted artifact`);
        pipeline = salvaged;
      } else {
        // The deadline error carries no cost — the core's FATAL catch may
        // still have persisted stats.totalCostUsd while unwinding (by now the
        // salvage poll has given it ample time to finish writing).
        if (spentUsd <= 0) {
          spentUsd = await prisma.pipelineRun.findUnique({ where: { id: executionId }, select: { steps: true } })
            .then(r => {
              const t = (r?.steps as Record<string, unknown> | null)?.totalCostUsd;
              return typeof t === 'number' ? t : 0;
            })
            .catch(() => 0);
        }
        return failResult(started, message, spentUsd > 0 ? { costUsd: spentUsd } : undefined);
      }
    } else {
      return failResult(started, message, spentUsd > 0 ? { costUsd: spentUsd } : undefined);
    }
  }

  let costUsd = getPipelineCostUsd(pipeline.stats);
  console.log(`[InquiryOrchestrator] Post-pipeline: cost=$${costUsd.toFixed(4)} trust=${pipeline.trustScore} quality=${pipeline.qualityScore} words=${countWordsHtml(pipeline.html)} html=${pipeline.html.length} chars`);

  // 4a. Handle pipeline refusal (insufficient evidence)
  if (pipeline.refusal) {
    console.warn(`[InquiryOrchestrator] Pipeline refused: ${pipeline.refusalReason}`);
    return failResult(started, pipeline.refusalReason || 'Pipeline refused: evidence insufficient', { costUsd });
  }

  // 4. Post-pipeline dedup by briefId (skip if pipeline refused)
  if (!req.skipDuplicateCheck && pipeline.briefId) {
    const briefDup = await findPublicationByBriefId(pipeline.briefId);
    if (briefDup) {
      console.log(`[InquiryOrchestrator] Brief ${pipeline.briefId} already published → ${briefDup.id}`);
      return {
        status: "skipped_duplicate",
        briefId: pipeline.briefId,
        publicationId: briefDup.id,
        publicId: briefDup.publicId ?? undefined,
        duplicateOf: briefDup.id,
        inquiry: pipeline.inquiry,
        pipeline,
        trustScore: pipeline.trustScore,
        qualityScore: pipeline.qualityScore,
        wordCount: countWordsHtml(pipeline.html),
        costUsd,
        durationMs: Date.now() - started,
      };
    }
  }

  // 5. Scores & gate — packaged into `assess` so the bounded regeneration
  // round can re-run the identical evaluation (scores → sign-off → gate →
  // revision round) on a regenerated artifact.
  // Spec shared across candidates: the question is identical for the
  // original and any regen, so a spec extracted once operationalizes all of
  // them. A regen whose extraction flaked inherits it — the substitution
  // check must run on the FINAL adopted artifact, not silently skip.
  let sharedQuestionSpec: import('./question-spec').QuestionSpec | undefined;
  const assess = async (p: InquiryPipelineResult) => {
    const scores = extractPipelineScores(
      p.stats,
      p.lineage,
      { trustScore: p.trustScore, qualityScore: p.qualityScore }
    );
    let aHtml = p.html;
    let aWordCount = countWordsHtml(aHtml);
    const aSourceIds = p.inquiry.sources.map((s) => s.id);
    const aPubType = depthToPublicationType(depth, p.format);

    const rawDa = (p.stats.devilsAdvocate ?? p.lineage.devilsAdvocate) as Record<string, unknown> | undefined;
    const aDa = getCompletedAdversarialEvaluation(p.stats, p.lineage);
    const optionalDa = req.pipelineOptions?.enableDevilsAdvocate === false
      && (!rawDa || (rawDa.skipped === true && !rawDa.error && rawDa.evaluationComplete !== false));
    const aFatal = (aDa?.fatalChallenges as number) ?? 0;

    let aSignOff: SignOffResult | undefined;
    if (req.requireResearcherSignOff) {
      try {
        aSignOff = await requestResearcherSignOff(question, aHtml, scores.trustScore);
      } catch (err: unknown) {
        console.warn(`[InquiryOrchestrator] Sign-off failed:`, err);
        aSignOff = {
          approved: false,
          decision: "revise",
          researcherName: "auto",
          domain: "technology",
          confidence: 0,
          comments: ["Sign-off unavailable — held for manual review"],
          timestamp: new Date(),
          trustScore: scores.trustScore,
        };
      }
    }

    const aTri = (p.stats.triangularJudge as Record<string, unknown> | undefined)?.verdict === 'override_da'
      || (p.stats.triangularJudge as Record<string, unknown> | undefined)?.verdict === 'downgrade';

    const gi = {
      format: aPubType,
      sourceIds: aSourceIds,
      trustScore: scores.trustScore,
      qualityScore: scores.qualityScore,
      // `|| undefined` discarded a real 0 coverage — the gate then fell back
      // to a derived source-marker count and could pass an uncited artifact.
      citationCoverage: scores.citationCoverage ?? undefined,
      devilsAdvocateScore: aDa?.publishabilityScore as number | undefined,
      fatalChallenges: aFatal,
      researcherDecision: aSignOff?.decision,
      triangularOverride: aTri,
      domain: req.domain,
      dbClaims: p.readerClaims,
      // Evidence-mass floor: publish requires ≥N semantically core sources
      // when the relevance screen produced a count (fixed-corpus replays
      // skip screening → check absent → no-op).
      coreSourceCount: typeof (p.stats.relevanceScreen as { coreCount?: number } | undefined)?.coreCount === 'number'
        ? (p.stats.relevanceScreen as { coreCount: number }).coreCount
        : undefined,
      minCoreSources: Number(process.env.NOMOSX_CORE_EVIDENCE_MIN ?? 8),
      // P0-4: MiniCheck verdicts on the published claims. Post-2026-12-21 the
      // verifier is a SEPARATE post-draft step (2h budget) that persists the
      // record onto the pipelineRun AFTER the pipeline ends — in-pipeline this
      // input is therefore absent by construction and the gate fails closed:
      // held pending verification, never published without the complete record.
      minicheckPublished: (p.stats.minicheckPublished as PublicationGateInput['minicheckPublished'] | undefined),
      centralScenario: p.stats.centralScenario as import('./editorial-types').CentralScenarioDecision | undefined,
      requireCentralScenario: p.stats.centralScenarioRequired === true || p.stats.editorialV2 === true,
      // P0/1: verdict evals attached to a replaced artifact version are invalid
      // — the gate hard-fails rather than publish on a stale verdict.
      staleEvaluations: (p.stats.evaluationFreshness as { verdictStale?: string[] } | undefined)?.verdictStale ?? [],
      // A deliberate skip (LAS pool-too-thin, budget guard, free-tier option)
      // is NOT a failed evaluation — counting it hard-failed every run that
      // hit the 80% DA budget guard with `evaluation_availability`, turning a
      // resource decision into a guaranteed hold. Only error/incomplete
      // verdicts are failures (S37 doctrine).
      // Thesis binding: the shipped verdict must stay inside the evidence
      // ceiling contracted upstream. Surfaced as a real gate check —
      // advisory-only adherence was the S39b failure mode.
      thesisAdherence: (() => {
        const tb = p.stats.thesisBinding as { statement?: string; adhered?: boolean; evaluationComplete?: boolean; adherenceReason?: string } | undefined;
        if (!tb?.statement) return undefined;
        return { adhered: tb.adhered, evaluationComplete: tb.evaluationComplete === true, reason: tb.adherenceReason };
      })(),
      // Lot 1 question_substituted: populated by the bounded check below
      // (corpus-derived theses only). Cached in stats — revision rounds
      // re-evaluate the gate without re-spending the check.
      questionSubstitution: (p.stats.questionSubstitution as PublicationGateInput['questionSubstitution'] | undefined)?.substituted === true
        ? (p.stats.questionSubstitution as PublicationGateInput['questionSubstitution'])
        : undefined,
      // P0-C: a verified forecastQuestion makes ≥1 real fetched series a
      // publication requirement — abstract-only numeric claims are not
      // verified evidence. quant.series undefined = quant never ran →
      // the gate check stays absent (fail-open contract).
      requiresQuantSeries: typeof p.stats.forecastQuestion === 'string' && p.stats.forecastQuestion.trim().length > 0,
      quantSeriesCount: typeof (p.stats.quant as { series?: number } | undefined)?.series === 'number'
        ? (p.stats.quant as { series: number }).series
        : undefined,
      // Claude §1.5: statistical numbers still unsourced after the final
      // sanitize pass — published notes must carry 0 (hard gate check).
      unsourcedNumberCount: typeof (p.stats.numericalGate as { violations?: number } | undefined)?.violations === 'number'
        ? (p.stats.numericalGate as { violations: number }).violations
        : undefined,
      atomicFactViolations: typeof (p.stats.atomicFactGate as { violations?: number } | undefined)?.violations === 'number'
        ? (p.stats.atomicFactGate as { violations: number }).violations
        : undefined,
      // Claude §1.6 step contracts — present iff a verified forecastQuestion
      // reached the run. Each violated contract is a hard-fail motif.
      forecastContract: (() => {
        const fq = typeof p.stats.forecastQuestion === 'string' ? p.stats.forecastQuestion.trim() : '';
        if (!fq) return undefined;
        const tb = p.stats.thesisBinding as { origin?: string; probability?: number } | undefined;
        const qSpec = p.stats.questionSpec as { horizon?: string } | undefined;
        const qFc = p.stats.questionForecast as { probability?: number } | undefined;
        return {
          thesisOrigin: tb?.origin,
          probability: typeof tb?.probability === 'number' ? tb.probability : qFc?.probability,
          horizon: qSpec?.horizon || fq,
          question: fq,
          // Claude §3 recency quota — recorded by rank-enrichment for
          // forecast runs; undefined when it never ran (fail-open).
          recentSourceCount: typeof (p.stats.corpusQuotas as { recent?: { count?: number } } | undefined)?.recent?.count === 'number'
            ? (p.stats.corpusQuotas as { recent: { count: number } }).recent.count
            : undefined,
          // Editorial position (2026-12-06): publish on information value —
          // the market reference and the impact flag decide whether an
          // extreme probability is a divergence / tail risk or a restatement.
          marketProbability: (() => {
            const m = (p.stats.swarmMarkets as { avgProbability?: number | null } | undefined)?.avgProbability;
            return typeof m === 'number' && Number.isFinite(m) ? m : null;
          })(),
          highImpact: (p.stats.questionSpec as { highImpact?: boolean } | undefined)?.highImpact === true,
        };
      })(),
      failedEvaluations: ['critic', 'criticPanel', 'devilsAdvocate', 'structuralEditor'].filter(key => {
        if (key === 'devilsAdvocate') return !aDa && !optionalDa;
        const evaluation = (p.stats[key] ?? p.lineage[key]) as Record<string, unknown> | undefined;
        return !!evaluation?.error || evaluation?.evaluationComplete === false;
      }).concat(
        // Verdict-bearing integrity evaluators that CRASHED leave no stats
        // entry — only a degradedSteps record — yet the trust blend silently
        // substitutes passing defaults (80/85/100). A run that lost every
        // integrity verifier must not publish on fabricated scores.
        ['FACT_CHECKER', 'CITATION_VERIFIER_LLM', 'CLAIM_GROUNDING', 'SYMBOLIC_VERIFY', 'SOURCE_CHECK']
          .filter(step =>
            Array.isArray((p.stats as any).degradedSteps) &&
            (p.stats as any).degradedSteps.some((d: any) => d?.step === step)
          )
      ),
    };

    // Lot 1 question_substituted: when the thesis was corpus-derived (no
    // registered hypothesis won), verify the shipped verdict actually
    // answers the operationalized question — the v10 failure mode was a
    // costs thesis under an emissions question. One bounded call, cached
    // in stats; only explicit `answers:false` produces a HOLD motif.
    if (p.stats.questionSubstitution === undefined) {
      // Propagate the spec across candidates (same question): a regen whose
      // extraction flaked inherits the original's operationalization instead
      // of skipping the check — run-11 had the check absent on 2 of 3 finals.
      let spec = (p.stats.questionSpec as import('./question-spec').QuestionSpec | undefined) ?? sharedQuestionSpec;
      // Mandatory on the final artifact: if EVERY candidate flaked spec
      // extraction, derive it once here (bounded ~$0.01 call, shared across
      // candidates) rather than silently skipping question_substituted.
      // P0-B: applies to ANY thesis origin — a bound hypothesis can still
      // ship a descriptive verdict that never answers the forecast question.
      if (!spec) {
        try {
          const { extractQuestionSpec } = await import('./question-spec');
          // P0-A: prefer the dispatch-verified forecastQuestion over the raw
          // research question — the spec must operationalize the ASKED
          // forecast, not whatever title the run happened to carry.
          const fq = typeof p.stats.forecastQuestion === 'string' && p.stats.forecastQuestion.trim()
            ? p.stats.forecastQuestion.trim() : question;
          spec = (await extractQuestionSpec(fq)) ?? undefined;
          if (spec) sharedQuestionSpec = spec;
        } catch { /* spec stays absent — check skips, never fabricates */ }
      }
      if (spec) {
        p.stats.questionSpec = spec;
        sharedQuestionSpec = spec;
      }
      const analysis = (p.lineage?.analysis ?? p.stats.analysis) as { verdict?: string; throughLine?: string } | undefined;
      // Fallback chain: analysis.verdict can collapse to an enum label
      // (REFRAIN lightweight synthesis emitted "tempered" — run-12), which
      // silently skipped the check. The bound thesis statement is the
      // authoritative position text when verdict is absent or degenerate.
      const thesisStmt = (p.stats.thesisBinding as { statement?: string } | undefined)?.statement;
      const verdictText = (typeof analysis?.verdict === 'string' && analysis.verdict.trim().length >= 20)
        ? analysis.verdict
        : (typeof thesisStmt === 'string' && thesisStmt.trim().length >= 20 ? thesisStmt : undefined);
      if (spec?.resolvable !== false && verdictText) {
        try {
          const { checkQuestionSubstitution } = await import('./question-spec');
          // Claude §1.4: the check must compare against the ASKED forecast
          // question, not the academic "How do…" research framing — run-12
          // passed the research question while the spec came from the fq.
          const askedQuestion = (typeof p.stats.forecastQuestion === 'string' && p.stats.forecastQuestion.trim())
            ? p.stats.forecastQuestion.trim() : question;
          const sub = await checkQuestionSubstitution({
            question: askedQuestion,
            spec,
            verdict: verdictText,
            throughLine: analysis?.throughLine,
          });
          if (sub) {
            p.stats.questionSubstitution = sub;
            if (typeof sub.costUsd === 'number') p.stats.totalCostUsd = (Number(p.stats.totalCostUsd) || 0) + sub.costUsd;
            console.log(`[InquiryOrchestrator] QUESTION CHECK: substituted=${sub.substituted} — ${sub.reason.slice(0, 120)}`);
          }
        } catch (subErr) {
          console.warn('[InquiryOrchestrator] question substitution check failed (non-blocking):', subErr);
        }
      }
    }
    // Refresh the gate input now that the check may have populated stats.
    gi.questionSubstitution = (p.stats.questionSubstitution as PublicationGateInput['questionSubstitution'] | undefined)?.substituted === true
      ? (p.stats.questionSubstitution as PublicationGateInput['questionSubstitution'])
      : undefined;

    let g = evaluatePublicationGate({ ...gi, html: aHtml });

    // Bounded DA retry: an incomplete adversarial evaluation is usually a
    // transient provider failure (HTTP/2 resets, freepool circuit), not a
    // verdict on the artifact — yet evaluation_availability fails closed and
    // the revision round is skipped entirely when evaluations are missing.
    // Give the evaluator ONE more shot on the final artifact before holding.
    if (gi.failedEvaluations.includes('devilsAdvocate')) {
      try {
        const { runDevilsAdvocate } = await import('./devils-advocate');
        const { buildAnalysisReviewText } = await import('./analysis-review-text');
        const retryDa = await runDevilsAdvocate(
          question,
          buildAnalysisReviewText((p.lineage.analysis ?? {}) as Record<string, unknown>, question),
          (p.inquiry.sources ?? []).map((s: any) => ({
            title: String(s?.title ?? ''), provider: String(s?.provider ?? 'unknown'), year: s?.year,
            excerpt: String(s?.fullText ?? s?.extractedText ?? s?.abstract ?? s?.content ?? '').slice(0, 3000) || undefined,
          })),
          { mode: p.format === 'strategic' ? 'strategic' : 'brief', domain: req.domain },
        );
        p.stats.totalCostUsd = (Number(p.stats.totalCostUsd) || 0) + (retryDa.costUsd ?? 0);
        p.stats.devilsAdvocate = {
          ...((p.stats.devilsAdvocate as Record<string, unknown> | undefined) ?? {}),
          verdict: retryDa.verdict,
          overallStrength: retryDa.overallStrength,
          publishabilityScore: retryDa.publishabilityScore,
          fatalChallenges: retryDa.fatalChallenges?.length ?? 0,
          majorChallenges: retryDa.majorChallenges?.length ?? 0,
          killShot: String(retryDa.killShot ?? '').slice(0, 400),
          evaluationComplete: retryDa.evaluationComplete === true,
          retriedAtGate: true,
        };
        const retryCompleted = getCompletedAdversarialEvaluation(p.stats, p.lineage);
        if (retryCompleted) {
          gi.devilsAdvocateScore = retryCompleted.publishabilityScore as number;
          gi.fatalChallenges = (retryCompleted.fatalChallenges as number) ?? 0;
          gi.failedEvaluations = gi.failedEvaluations.filter(k => k !== 'devilsAdvocate');
          g = evaluatePublicationGate({ ...gi, html: aHtml });
          console.log(`[InquiryOrchestrator] DA gate-retry completed: ${retryCompleted.verdict}/${retryCompleted.publishabilityScore}`);
        } else {
          console.warn('[InquiryOrchestrator] DA gate-retry still incomplete — holding');
        }
      } catch (daErr) {
        console.warn('[InquiryOrchestrator] DA gate-retry failed (non-blocking):', daErr);
      }
    }

    let r = evaluatePublicationReadiness({
      type: aPubType,
      trustScore: scores.trustScore,
      qualityScore: scores.qualityScore,
      citationCoverage: scores.citationCoverage,
      wordCount: aWordCount,
      sourceIds: aSourceIds,
      domain: req.domain,
    });

    // ── REVISION ROUND: a gate failure is routed back to corrective agents
    // instead of ending the run. The controller repairs what it can
    // (deterministic scenario re-render, citation backfill, surgical content
    // edits on DA objections, copy-edit on style violations), then the gate
    // and readiness are re-evaluated on the revised artifact. Bounded. ──
    if ((g.decision !== "publish" || !r.ok) && gi.failedEvaluations.length === 0) {
      try {
        const { reviseForGate } = await import('./revision-controller');
        const revision = await reviseForGate({
          html: aHtml,
          gate: g,
          centralScenario: gi.centralScenario,
          requireCentralScenario: gi.requireCentralScenario,
          sourceCount: aSourceIds.length,
          analysis: p.lineage.analysis as Record<string, unknown> | undefined,
          sources: p.inquiry.sources as { title: string; authors?: { author?: { name?: string } }[]; provider?: string }[],
          devilsAdvocate: aDa,
          criticPanel: p.stats.criticPanel as { dimensions?: { dimension: string; score: number; findings: string[]; mustFix: boolean }[] } | undefined,
          trustComponents: (p.stats.criticalLoop as { components?: Record<string, number | null> } | undefined)?.components as import('./revision-controller').RevisionInput['trustComponents'],
          budgetConstrained: (p.stats.budgetConstrained as boolean | undefined) === true,
          correctorOutcomes: (p.stats.correctorOutcomes ??= []) as { corrector: string; resolved: boolean; note: string }[],
        });
        costUsd += revision.costUsd;
        if (revision.changed) {
          const gateBefore = g.decision;
          aHtml = revision.html;
          aWordCount = countWordsHtml(aHtml);
          if (revision.actions.some(action => action.startsWith('substance_weak: resolved'))) {
            // The surgical rewrite invalidated the DA verdict — but marking it
            // stale without re-certifying guarantees an evaluation_freshness
            // hold on every successful substance repair (observed live: held
            // run with all content checks passing). Re-run DA once on the
            // revised artifact text; a completed verdict re-certifies, an
            // incomplete one stays stale (fail-closed, same as before).
            try {
              const { runDevilsAdvocate } = await import('./devils-advocate');
              const revisedText = aHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 30000);
              const reDa = await runDevilsAdvocate(
                question,
                revisedText,
                (p.inquiry.sources ?? []).map((s: any) => ({
                  title: String(s?.title ?? ''), provider: String(s?.provider ?? 'unknown'), year: s?.year,
                  excerpt: String(s?.fullText ?? s?.extractedText ?? s?.abstract ?? s?.content ?? '').slice(0, 3000) || undefined,
                })),
                { mode: p.format === 'strategic' ? 'strategic' : 'brief', domain: req.domain },
              );
              costUsd += reDa.costUsd ?? 0;
              p.stats.devilsAdvocate = {
                ...((p.stats.devilsAdvocate as Record<string, unknown> | undefined) ?? {}),
                verdict: reDa.verdict,
                overallStrength: reDa.overallStrength,
                publishabilityScore: reDa.publishabilityScore,
                fatalChallenges: reDa.fatalChallenges?.length ?? 0,
                majorChallenges: reDa.majorChallenges?.length ?? 0,
                killShot: String(reDa.killShot ?? '').slice(0, 400),
                evaluationComplete: reDa.evaluationComplete === true,
                recertifiedAfterRevision: true,
              };
              if (reDa.evaluationComplete === true) {
                gi.devilsAdvocateScore = reDa.publishabilityScore as number;
                gi.fatalChallenges = reDa.fatalChallenges?.length ?? 0;
                gi.failedEvaluations = gi.failedEvaluations.filter(k => k !== 'devilsAdvocate');
                console.log(`[InquiryOrchestrator] DA re-certified after substance repair: ${reDa.verdict}/${reDa.publishabilityScore}`);
              } else {
                gi.staleEvaluations = [...new Set([...gi.staleEvaluations, 'devilsAdvocate'])];
                console.warn('[InquiryOrchestrator] DA re-certification incomplete — verdict stays stale');
              }
            } catch (reDaErr) {
              console.warn('[InquiryOrchestrator] DA re-certification failed (fail-closed):', reDaErr);
              gi.staleEvaluations = [...new Set([...gi.staleEvaluations, 'devilsAdvocate'])];
            }
          }
          // Substance/copy edits can paraphrase inside the central-scenario
          // block — the gate compares rendered text to the persisted decision
          // field-by-field, so any drift is a guaranteed central_scenario hold.
          // Re-assert the block deterministically before re-gating (the same
          // invariant persistence-tail applies before persist).
          if (gi.centralScenario) {
            const { ensureCentralScenarioBlock } = await import('./revision-controller');
            const repair = ensureCentralScenarioBlock(aHtml, gi.centralScenario, aSourceIds.length);
            if (repair.changed) {
              aHtml = repair.html;
              aWordCount = countWordsHtml(aHtml);
              console.log('[InquiryOrchestrator] REVISION: central-scenario block re-asserted after edits');
            }
          }
          // The revision mutated the artifact — scores.citationCoverage was
          // computed on the PRE-revision HTML (citation backfill/substance
          // edits change which claim-sentences carry [SRC-N]). Recompute
          // coverage from the revised artifact's own evidence ledger so the
          // re-gate judges what actually ships (audit finding: stale metrics
          // consumed post-mutation).
          try {
            const { buildEvidenceLedger } = await import('./evidence-ledger');
            const revLedger = buildEvidenceLedger(aHtml);
            if (revLedger.claimCount > 0) {
              gi.citationCoverage = revLedger.citedClaimCount / revLedger.claimCount;
            }
          } catch { /* keep prior coverage */ }
          g = evaluatePublicationGate({ ...gi, html: aHtml });
          r = evaluatePublicationReadiness({
            type: aPubType, trustScore: scores.trustScore, qualityScore: scores.qualityScore,
            citationCoverage: gi.citationCoverage ?? scores.citationCoverage, wordCount: aWordCount, sourceIds: aSourceIds, domain: req.domain,
          });
          (p.stats as Record<string, unknown>).revision = {
            actions: revision.actions, costUsd: revision.costUsd,
            gateBefore, gateAfter: g.decision,
          };
          console.log(`[InquiryOrchestrator] REVISION: ${revision.actions.length} action(s), $${revision.costUsd.toFixed(4)} — gate ${gateBefore} → ${g.decision} | ${revision.actions.join(' | ')}`);
        }
      } catch (revErr) {
        console.warn(`[InquiryOrchestrator] Revision round failed (non-blocking):`, revErr);
        recordDegradedStep(pipeline.stats as Record<string, unknown>, 'REVISION_ROUND', revErr);
      }
    }

    // ── FINAL JUDGE (plan §3.3) — one Sonnet 5.5 call per publication
    // candidate, after the deterministic gate passed. A cross-family senior
    // editor confirms coherence, thesis↔position match, and that no
    // unsupported probability is claimed. A judge veto downgrades to hold —
    // an unavailable judge is advisory (recorded, never blocking). ──
    if (g.decision === 'publish' && process.env.NOMOSX_FINAL_JUDGE !== '0') {
      try {
        const { callLLM } = await import('../llm/unified-llm');
        const plainText = aHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 24000);
        const verdict = await callLLM({
          task: 'final_judge',
          jsonMode: true,
          temperature: 0.1,
          maxTokens: 400,
          maxCostUsd: 0.05,
          messages: [
            {
              role: 'system',
              content: `You are the senior editor of a forecasting think tank making the final publication decision on ONE candidate note. Judge strictly:
- Coherence: does the analysis support the stated thesis end-to-end?
- Position match: does the published probability/verdict match the reasoning?
- Unsupported claims: any numeric claim or probability asserted without evidence?
Return JSON: {"publishable": true|false, "reason": "<one sentence>", "fatalIssue": "<the single worst defect or empty>"}`,
            },
            { role: 'user', content: `QUESTION: ${question}\n\nNOTE (final artifact):\n${plainText}` },
          ],
        });
        costUsd += verdict.costUsd ?? 0;
        // Independence enforcement (user directive 2026-12-15): the final judge
        // must NEVER be the analyst's family. Routing pins final_judge to kimi
        // and the analyst to deepseek, but a mid-call failover can land the
        // verdict on the producer's family — that vote is self-judgment and
        // is discarded as unavailable (advisory, never blocking, same as an
        // unavailable judge).
        const judgeFam = ((verdict as { effectiveFamily?: string }).effectiveFamily ?? verdict.family) as string | undefined;
        const analystFam = 'glm'; // TASK_ASSIGNMENT.analyst_brief provider (v13 regime) — single source of truth is the routing table; pinned here for the enforcement path — single source of truth is the routing table; pinned here for the enforcement path
        if (judgeFam && judgeFam === analystFam) {
          console.warn(`[InquiryOrchestrator] FINAL JUDGE independence violation — verdict landed on producer family ${judgeFam}, discarded (advisory)`);
          (pipeline.stats as Record<string, unknown>).finalJudge = {
            discarded: true, reason: `independence violation: judge family == analyst family (${judgeFam})`,
          };
          throw new Error('final_judge_independence_violation');
        }
        const parsed = JSON.parse(verdict.content || '{}') as { publishable?: boolean; reason?: string; fatalIssue?: string };
        (pipeline.stats as Record<string, unknown>).finalJudge = {
          publishable: parsed.publishable, reason: String(parsed.reason ?? '').slice(0, 300),
          fatalIssue: String(parsed.fatalIssue ?? '').slice(0, 300), costUsd: verdict.costUsd,
        };
        if (parsed.publishable === false) {
          console.log(`[InquiryOrchestrator] FINAL JUDGE veto: ${parsed.reason} — downgrading publish → hold`);
          g = {
            ...g,
            decision: 'hold',
            checks: [...g.checks, {
              checkType: 'final_judge', passed: false,
              details: String(parsed.fatalIssue || parsed.reason || 'final judge veto').slice(0, 300),
            }],
          };
        }
      } catch (fjErr) {
        console.warn('[InquiryOrchestrator] Final judge unavailable (advisory, non-blocking):', fjErr);
        recordDegradedStep(pipeline.stats as Record<string, unknown>, 'FINAL_JUDGE', fjErr);
      }
    }

    return {
      scores, html: aHtml, wordCount: aWordCount, sourceIds: aSourceIds,
      pubType: aPubType, da: aDa, fatalChallenges: aFatal, signOff: aSignOff,
      triangularOverride: aTri, gate: g, readiness: r, gateInput: { ...gi, html: aHtml },
    };
  };

  let assessment = await assess(pipeline);

  // ── REGENERATION ROUND (once, bounded): if the gate still fails on
  // substance — weak analysis, adversarial objections, unreadable prose —
  // rather than on missing evidence, re-run the pipeline on the SAME corpus
  // (seedSourceIds skip the scout) with the gate's findings injected as
  // mandatory analyst corrections. The regenerated artifact is adopted only
  // if it strictly beats the original (stagnation detection — a worse or
  // equal rewrite is discarded). Evidence-bound failures (source_depth,
  // refusal, trust<40) are NOT regenerated: no rewrite can fix a thin
  // corpus — the dispatcher falls back to the next radar candidate. ──
  if (assessment.gate.decision !== "publish" || !assessment.readiness.ok) {
    try {
      const { shouldRegenerate, buildFailureFeedback, attemptScore, daFailureSignature, judgeRegenWinner } = await import('./revision-controller');
      // Regen-futility memory (R2-MAD-style): the experience bank records
      // 'regen' entries when a same-corpus regen reproduced the identical DA
      // failure signature. A related question that already paid for that
      // lesson skips the retry. Frozen channel 'regen:memory' — old fixtures
      // without it inject nothing (hasFrozenInput guard, same as debate).
      let regenFutile = false;
      try {
        const { hasFrozenInputs, hasFrozenInput, captureInput } = await import('./frozen-inputs');
        const replayingFrozen = hasFrozenInputs();
        if (!replayingFrozen || hasFrozenInput('regen:memory')) {
          const entries = await captureInput('regen:memory', async () => {
            const { getRelevantExperience } = await import('./knowledge-infrastructure');
            return getRelevantExperience(question.slice(0, 100), 'regen');
          });
          const daNow = assessment.da as { verdict?: string; topChallenges?: { type: string }[] } | undefined;
          const sigTypes = new Set((daNow?.topChallenges ?? []).map(c => c.type).filter(Boolean));
          regenFutile = (Array.isArray(entries) ? entries : []).some((e: any) => {
            const m = /^daFutile:(\w+)\|types=([^|]+)/.exec(String(e?.pattern ?? ''));
            if (!m || m[1] !== daNow?.verdict || sigTypes.size === 0) return false;
            const priorTypes = new Set(m[2].split('+').filter(Boolean));
            const shared = [...sigTypes].filter(t => priorTypes.has(t)).length;
            return shared >= Math.max(1, Math.ceil(sigTypes.size / 2));
          });
        }
      } catch { /* memory read is advisory — never block the decision */ }
      const regen = shouldRegenerate({
        gate: assessment.gate,
        refusal: !!pipeline.refusal,
        budgetConstrained: (pipeline.stats.budgetConstrained as boolean | undefined) === true,
        devilsAdvocate: assessment.da as { publishabilityScore?: number; fatalChallenges?: number; verdict?: string; topChallenges?: { type: string; text: string }[] } | undefined,
        qualityScore: assessment.scores.qualityScore,
        trustScore: assessment.scores.trustScore,
        regenFutile,
      });
      // Time guard: a seeded regeneration skips the scout (the slowest phase)
      // and rides the reader cache — it still needs ~25-35min for council +
      // Delphi + render + evals. Judge feasibility against the REAL parent
      // deadline, not a static elapsed threshold: a regen launched with less
      // headroom reliably dies mid-eval and wastes its whole spend.
      const elapsedMs = Date.now() - started;
      const parentDeadlineEarly = getExecutionDeadlineAt();
      const parentHeadroomMs = parentDeadlineEarly
        ? parentDeadlineEarly - Date.now()
        : 95 * 60_000 - elapsedMs;
      const MIN_REGEN_WINDOW_MS = 40 * 60 * 1000;
      // Frozen for record/replay: wall-clock headroom is infinite at replay
      // speed — an unfrozen guard would launch a regen the record skipped
      // (or vice versa), diverging the entire second pass.
      const regenHeadroomOk = captureInputSync('time:orchestrator-regen-headroom', () => parentHeadroomMs >= MIN_REGEN_WINDOW_MS);
      if (regen.regenerate && !regenHeadroomOk) {
        console.log(`[InquiryOrchestrator] REGEN skipped: ${Math.round(parentHeadroomMs / 60000)}min parent headroom — needs ~40min (regen ≤35min + persist tail)`);
      } else if (regen.regenerate) {
        const feedback = buildFailureFeedback({
          gate: assessment.gate,
          devilsAdvocate: assessment.da as { verdict?: string; publishabilityScore?: number; topChallenges?: { type: string; text: string }[]; killShot?: string } | undefined,
          criticPanel: pipeline.stats.criticPanel as { dimensions?: { dimension: string; score: number; findings: string[]; mustFix: boolean }[] } | undefined,
          structuralEditor: pipeline.stats.structuralEditor as { overallStructure?: number; topSuggestions?: string[]; topSectionIssues?: string[]; topGaps?: string[] } | undefined,
        });
        console.log(`[InquiryOrchestrator] REGEN (${regen.reason}) — re-running analysis on same corpus with ${feedback.length}-char feedback`);
        // Bounded child scope: an unbounded regen can consume the dispatch
        // deadline entirely (its internal gap-fill scouts + re-analysis ran
        // ~40min in the S32 live run) and leave zero headroom for the
        // gate+persist of the ORIGINAL artifact — a held item was then lost
        // mid-transaction. The regen is bounded by a child scope sized from
        // the REAL parent deadline: the S33 live run showed 25min dies
        // mid-DA (council + Delphi + render + evals ≈ 30-35min on paid
        // models); on expiry the abort unwinds only the child scope and the
        // original result persists, with salvage.
        // Derive the cap from the REAL parent deadline (the dispatch scope),
        // not a hardcoded 95min envelope — the observed 25min expiry came from
        // exactly this mismatch: the formula authorised a regen the actual
        // parent scope could not host. Reserve 5min for the gate+persist tail
        // of the ORIGINAL artifact after the regen returns.
        // The flat 35min cap was sized for brief corpora — a memo regen on a
        // 41-source corpus timed out at exactly 2100000ms with reader+analyst
        // done and the quality tail unfinished (~$0.29 wasted). The cap now
        // scales with REAL parent headroom up to REGEN_MAX_MS (default 50min,
        // env-tunable): more time only when the dispatch scope can host it —
        // the headroom-5min bound still protects the persist tail.
        const regenMaxMs = Number(process.env.NOMOSX_REGEN_MAX_MS ?? 50 * 60_000);
        const regenBudgetMs = Math.min(regenMaxMs, Math.max(8 * 60_000, parentHeadroomMs - 5 * 60_000));
        const regenStarted = Date.now();
        const regenExecutionId = randomUUID();
        let regenPipeline: Awaited<ReturnType<typeof runInquiryPipeline>> | null = null;
        let regenFailedSpend = 0;
        try {
          regenPipeline = await withExecutionDeadline(regenBudgetMs, 'regen', () =>
            runInquiryPipeline({
              question,
              depth,
              domain: req.domain,
              pipelineOptions: {
                ...mergePipelineOptions(req),
                executionId: regenExecutionId,
                priorFailureFeedback: feedback,
                // The regen REWRITES the analysis — durable checkpoints would
                // replay attempt-1's 'analyst' step and produce the identical
                // artifact. priorReadings covers the expensive reader reuse
                // explicitly instead.
                useDurableExecution: false,
                priorReadings: pipeline.readings,
                // Rewrite on a FIXED corpus — gap-fill scouts would add sources,
                // force re-reads, and blow the bounded regen window (observed:
                // regen died mid-reader at the 25min cap).
                skipGapFillRetrieval: true,
                // Keep the publication language contract — without it the regen
                // re-derives language from the question and can silently flip
                // the artifact's language.
                publicationLanguage: pubLang,
                // The primer must not treat attempt-1's just-persisted brief as
                // prior coverage ("Last coverage: … (0 days ago)") — only briefs
                // older than this run's start are institutional memory.
                primerCoverageCutoff: new Date(started),
              },
              seedSourceIds: assessment.sourceIds.length >= 8 ? assessment.sourceIds : seedSourceIds,
            })
          );
        } catch (regenErr) {
          // Spend incurred before the throw is attached by runPipelineCore.
          if (typeof (regenErr as any)?.costUsd === 'number') regenFailedSpend = (regenErr as any).costUsd;
          // The regen persists its brief + evaluator stats before the
          // non-critical tail (embeddings, KG, enrichment lookups) — observed
          // live: a regen wrote trust=86/quality=80 then died in the tail,
          // and the orchestrator discarded a publishable artifact. Salvage
          // the persisted regen brief exactly like a main-pipeline timeout.
          if (String(regenErr).includes('timed out')) {
            console.warn(`[InquiryOrchestrator] REGEN timed out — attempting salvage of persisted regen brief`);
            regenPipeline = await salvageTimedOutPipeline(question, regenStarted, depth, 180_000, regenExecutionId).catch(() => null);
            if (regenPipeline) console.log(`[InquiryOrchestrator] REGEN salvaged: brief ${regenPipeline.briefId} recovered (trust=${regenPipeline.trustScore} quality=${regenPipeline.qualityScore})`);
            // Deadline errors carry no attached cost — recover the spend the
            // unwinding core persisted into the regen's PipelineRun steps.
            if (!regenPipeline && regenFailedSpend <= 0) {
              regenFailedSpend = await prisma.pipelineRun.findUnique({ where: { id: regenExecutionId }, select: { steps: true } })
                .then(r => {
                  const t = (r?.steps as Record<string, unknown> | null)?.totalCostUsd;
                  return typeof t === 'number' ? t : 0;
                })
                .catch(() => 0);
            }
          }
          if (!regenPipeline) {
            console.warn(`[InquiryOrchestrator] Regeneration round failed (non-blocking):`, regenErr);
            recordDegradedStep(pipeline.stats as Record<string, unknown>, 'REGENERATION_ROUND', regenErr);
          }
        }
        // Bank regen spend even when it produced no artifact — runPipelineCore
        // attaches the incurred cost to the thrown error.
        costUsd += regenPipeline ? getPipelineCostUsd(regenPipeline.stats) : regenFailedSpend;
        if (regenPipeline && !regenPipeline.refusal && regenPipeline.html) {
          const reAssessed = await assess(regenPipeline);
          const before = attemptScore({ gate: assessment.gate, trustScore: assessment.scores.trustScore, qualityScore: assessment.scores.qualityScore });
          const after = attemptScore({ gate: reAssessed.gate, trustScore: reAssessed.scores.trustScore, qualityScore: reAssessed.scores.qualityScore });
          // P1-B independent winner judge: the original-vs-regen choice is a
          // winner's-curse trap on composite scores — one bounded LLM call
          // picks the attempt closer to publishable (position-blind A/B).
          // Null → fall back to the monotone attemptScore witness.
          const origAnalysis = (pipeline.lineage?.analysis ?? pipeline.stats.analysis) as { verdict?: string; throughLine?: string } | undefined;
          const regenAnalysis = (regenPipeline.lineage?.analysis ?? regenPipeline.stats.analysis) as { verdict?: string; throughLine?: string } | undefined;
          const gateFailsOf = (g: typeof assessment.gate) => g.checks.filter(c => !c.passed).map(c => c.checkType ?? 'unknown');
          const judged = await judgeRegenWinner({
            question,
            original: {
              verdict: origAnalysis?.verdict, throughLine: origAnalysis?.throughLine,
              gateFails: gateFailsOf(assessment.gate),
              trustScore: assessment.scores.trustScore, qualityScore: assessment.scores.qualityScore,
            },
            regen: {
              verdict: regenAnalysis?.verdict, throughLine: regenAnalysis?.throughLine,
              gateFails: gateFailsOf(reAssessed.gate),
              trustScore: reAssessed.scores.trustScore, qualityScore: reAssessed.scores.qualityScore,
            },
            runId: pipeline.stats?.runId as string | undefined,
          });
          // P1-B: the judge picks the winner; attemptScore is telemetry +
          // fallback when the judge is unavailable.
          const adoptRegen = judged ? judged.winner === 'regen' : after > before;
          if (adoptRegen) {
            console.log(`[InquiryOrchestrator] REGEN adopted${judged ? ` (independent judge: ${judged.reason.slice(0, 120)})` : ''}: attempt ${before} → ${after} (gate ${assessment.gate.decision} → ${reAssessed.gate.decision})`);
            (regenPipeline.stats as Record<string, unknown>).regeneration = {
              adopted: true, scoreBefore: before, scoreAfter: after, reason: regen.reason,
              winnerJudge: judged ?? undefined,
            };
            pipeline = regenPipeline;
            assessment = reAssessed;
          } else {
            console.log(`[InquiryOrchestrator] REGEN discarded${judged ? ` (independent judge: ${judged.reason.slice(0, 120)})` : `: attempt ${before} → ${after} — stagnation/regression`}, original kept`);
            (pipeline.stats as Record<string, unknown>).regeneration = {
              adopted: false, scoreBefore: before, scoreAfter: after, reason: regen.reason,
              winnerJudge: judged ?? undefined,
            };
            // Futility signal: the regen reproduced the IDENTICAL DA failure
            // signature — rewriting cannot fix this failure class on this
            // corpus. Bank it so the next related question skips the retry.
            const daSigBefore = daFailureSignature(assessment.da as { verdict?: string; fatalChallenges?: number; topChallenges?: { type: string }[] } | undefined);
            const daSigAfter = daFailureSignature(reAssessed.da as { verdict?: string; fatalChallenges?: number; topChallenges?: { type: string }[] } | undefined);
            if (daSigBefore && daSigAfter && daSigBefore === daSigAfter) {
              (pipeline.stats as Record<string, unknown>).regeneration = {
                ...((pipeline.stats as Record<string, unknown>).regeneration as object),
                sameDaSignature: true, daSignature: daSigBefore.slice(0, 120),
              };
              try {
                // Replay/freeze runs must not bank lessons — same gate as
                // persistence-tail (phantom experience corrupts the bank).
                const { learningWritesEnabled } = await import('./learning-gate');
                if (!learningWritesEnabled()) throw new Error('learning frozen');
                const { recordExperience } = await import('./knowledge-infrastructure');
                const daTypes = [...new Set(((assessment.da as { topChallenges?: { type: string }[] } | undefined)?.topChallenges ?? [])
                  .map(c => c.type).filter(Boolean))].sort().join('+');
                recordExperience(
                  question.slice(0, 100), question, 'regen',
                  `Same-corpus regeneration reproduced the identical Devil's Advocate failure (signature "${daSigBefore.slice(0, 90)}") — attempt ${before}→${after}, original kept. Rewriting cannot fix this failure class on this corpus.`,
                  `daFutile:${(assessment.da as { verdict?: string } | undefined)?.verdict ?? 'reject'}|types=${daTypes}`,
                  0.2,
                  'Same-corpus regen on a DA reject/major_revision whose challenge types recur identically'
                );
              } catch { /* banking is advisory — never block persistence */ }
            }
          }
        } else if (regenPipeline) {
          console.warn(`[InquiryOrchestrator] REGEN produced no artifact (${regenPipeline.refusalReason ?? 'empty'}) — original kept`);
        }
      }
    } catch (regenErr) {
      console.warn(`[InquiryOrchestrator] Regeneration round failed (non-blocking):`, regenErr);
      recordDegradedStep(pipeline.stats as Record<string, unknown>, 'REGENERATION_ROUND', regenErr);
    }
  }

  // Unpack the final assessment for the status logic below.
  const { trustScore, qualityScore, citationCoverage } = assessment.scores;
  let html = assessment.html;
  const wordCount = assessment.wordCount;
  const sourceIds = assessment.sourceIds;
  const pubType = assessment.pubType;
  const formatKey = pipeline.format === "strategic" ? "strategic" : "brief";
  const da = assessment.da;
  const daVerdict = da?.verdict as string | undefined;
  const fatalChallenges = assessment.fatalChallenges;
  const signOff = assessment.signOff;
  const triangularOverride = assessment.triangularOverride;
  const gate = assessment.gate;
  const readiness = assessment.readiness;

  // P1-B.4 — barrier audit for the future Conformal Risk Control calibration:
  // every run logs the gate decision, its component scores, and the objective
  // defects observed (fatal pipeline error, question substitution, DA fatal
  // objection). Prediction resolution is joined post-hoc from the forecast
  // ledger — this row is the label-side input for the ~50-note calibration.
  try {
    const failedNames = gate.checks.filter(c => !c.passed).map(c => c.checkType ?? 'unknown');
    const daNow = da as { verdict?: string; fatalChallenges?: number } | undefined;
    (pipeline.stats as Record<string, unknown>).barrierAudit = {
      gateDecision: gate.decision,
      failedChecks: failedNames,
      trustScore, qualityScore,
      devilsAdvocateVerdict: daNow?.verdict ?? null,
      devilsAdvocateFatal: daNow?.fatalChallenges ?? 0,
      questionSubstituted: (pipeline.stats.questionSubstitution as { substituted?: boolean } | undefined)?.substituted === true,
      // Claude §1.6: forecast-contract motifs (thesis_origin_not_forecast,
      // low_information_value, horizon_*,
      // question_not_displayed) — the calibration label side needs the
      // named defect, not just the check name.
      forecastContract: (() => {
        const c = gate.checks.find(x => x.checkType === 'forecast_contract');
        return c ? { passed: c.passed, details: c.details } : null;
      })(),
      thesisAdhered: (pipeline.stats.thesisBinding as { adhered?: boolean } | undefined)?.adhered ?? null,
      qualityBar: Number(process.env.NOMOSX_QUALITY_BAR ?? 72),
      regen: (pipeline.stats.regeneration as { adopted?: boolean; winnerJudge?: { winner?: string } } | undefined) ?? null,
      predictionResolution: 'pending', // resolved later from the forecast ledger
      recordedAt: new Date().toISOString(),
    };
  } catch { /* audit is telemetry — never block */ }

  // OT-8: persist the final gate verdict into PipelineRun.steps so the
  // per-check decision is reconstructible from the run record (previously
  // only stored inside publication metadata — invisible on held/failed runs).
  const { evaluateBinaryGate } = await import('./binary-gate');
  const claimBinding = pipeline.stats.claimBinding as { links?: number; weak?: number } | undefined;
  const boundTotal = (claimBinding?.links ?? 0) + (claimBinding?.weak ?? 0);
  const binaryChecks = evaluateBinaryGate({
    claimsEntailmentRatio: boundTotal > 0 ? (claimBinding?.links ?? 0) / boundTotal : undefined,
    // Numbers: share of numeric claims the fact-checker found free of a
    // major or fatal discrepancy against their cited source. An errored or
    // absent fact-check stays 'no data' and fails.
    numbersTracedRatio: (() => {
      const fcStats = pipeline.stats.factChecker as { totalClaims?: number; evaluatedClaims?: number; majorIssues?: number; fatalIssues?: number; error?: string; citance?: { evaluationComplete?: boolean } } | undefined;
      if (!fcStats || fcStats.error) return undefined;
      // An incomplete citance pass means part of the evaluated set never got
      // a verdict — the ratio would be computed on a partially-judged
      // denominator. Treat as 'no data' → binary gate fails closed.
      if (fcStats.citance && fcStats.citance.evaluationComplete === false) return undefined;
      // Denominator must be evaluatedClaims (all verdict rows: numerical +
      // citance). totalClaims counts only extracted numerical claims — with
      // the citance path dominant, issues outnumbered it and the ratio
      // collapsed to 0% on every run regardless of actual support.
      const denom = fcStats.evaluatedClaims ?? fcStats.totalClaims;
      if (typeof denom !== 'number') return undefined;
      // denom === 0 used to return 1 (pass) — a run that produced NO
      // evaluable claims passed the numbers gate by vacuity. No data →
      // fail closed.
      if (denom === 0) return undefined;
      return Math.max(0, denom - (fcStats.majorIssues ?? 0) - (fcStats.fatalIssues ?? 0)) / denom;
    })(),
    centralScenarioSelectedBy:
      (pipeline.stats.swarmElection as { selectedBy?: string } | undefined)?.selectedBy ??
      (pipeline.stats.centralScenario as { selectedBy?: string } | undefined)?.selectedBy,
    scenariosFromChain:
      !!(pipeline.stats.swarmElection as { scenarioId?: string } | undefined)?.scenarioId,
    scenarioDominant:
      typeof (pipeline.stats.swarmElection as { dominant?: boolean } | undefined)?.dominant === 'boolean'
        ? (pipeline.stats.swarmElection as { dominant?: boolean }).dominant
        : undefined,
    swarmVotes: (() => {
      // Per-link minimum, not the run total: 15 voters over 2 links report
      // 30 "valid votes" while one link may hold only a handful.
      // Filter to conditioned chain links — sentinel forecasts (voteId
      // 9000+) ride the same array with thin votes and used to drag the
      // min below threshold, holding a healthy election (audit finding).
      const chainLinkIds = new Set(
        ((pipeline.stats.chainScenarios as { uncertainties?: Array<{ linkId?: number }> } | undefined)?.uncertainties ?? [])
          .map(u => u.linkId).filter((n): n is number => typeof n === 'number')
      );
      const sf = pipeline.stats.swarmForecasts as { forecasts?: Array<{ linkId?: number; validVotes: number; families: number }> } | undefined;
      const health = pipeline.stats.swarmHealth as { healthy?: boolean; splitElectable?: boolean } | undefined;
      const fc = (sf?.forecasts ?? []).filter(f =>
        // Sentinels ride linkId >= SENTINEL_VOTE_ID_BASE (9000) — exclude even
        // when the chain-link set is unavailable (fail-closed on sentinels).
        ((typeof f.linkId === 'number') && f.linkId > 0 && f.linkId < 9000)
        && (chainLinkIds.size === 0 || (typeof f.linkId === 'number' && chainLinkIds.has(f.linkId))));
      // No conditioned chain link was voted (thin causal chain) but the
      // asked question itself was: its ballot IS the vote this run cast.
      // Reporting 'no data' there hid a healthy 3-family question ballot.
      const qf = pipeline.stats.questionForecast as { validVotes?: number; families?: number } | undefined;
      const rows = fc.length
        ? fc
        : (typeof qf?.validVotes === 'number' && typeof qf?.families === 'number'
            ? [{ validVotes: qf.validVotes, families: qf.families }]
            : []);
      return rows.length
        ? {
            valid: Math.min(...rows.map(f => f.validVotes)),
            families: Math.min(...rows.map(f => f.families)),
            converged: health?.healthy === true || health?.splitElectable === true,
            split: health?.healthy !== true && health?.splitElectable === true,
          }
        : undefined;
    })(),
    // Same participation bar as the health check and the elector
    // (arbiter-foresight: agentic = 3 deep forecasters, floor 2).
    swarmMinValidVotes: (pipeline.stats.swarmForecasts as { mode?: string } | undefined)?.mode === 'agentic' ? 2 : 8,
    resolvablePredictions: (pipeline.stats.predictions as { registered?: number } | undefined)?.registered,
    // fatalChallenges is a COUNT (aFatal), not an array — the previous
    // Array.isArray guard made this permanently undefined.
    unansweredObjections: typeof fatalChallenges === 'number' ? fatalChallenges : undefined,
  });
  (pipeline.stats as Record<string, unknown>).publicationGate = {
    binaryChecks,
    decision: gate.decision,
    readinessOk: readiness.ok,
    checks: gate.checks?.map((c: { checkType?: string; name?: string; passed: boolean; details?: string }) => ({
      check: c.checkType ?? c.name,
      passed: c.passed,
      details: c.details,
    })),
    reasons: gate.reasons,
    // Silent-degradation disclosure: non-blocking step failures are correct
    // engineering, but the publication decision must be able to see what the
    // run lost. stats.degradedSteps is the aggregated ledger.
    degradedSteps: Array.isArray((pipeline.stats as Record<string, any>).degradedSteps)
      ? (pipeline.stats as Record<string, any>).degradedSteps
      : [],
  };

  // Lot 5 observability: attach the gate verdict + artifact versions to the
  // Langfuse trace (fire-and-forget, no-op unless ENABLE_LANGFUSE=true).
  try {
    const { traceGateVerdict } = await import('./langfuse');
    const freshness = (pipeline.stats as Record<string, any>).evaluationFreshness;
    traceGateVerdict(executionId, {
      decision: gate.decision,
      trustScore,
      qualityScore,
      failedChecks: (gate.checks ?? [])
        .filter((c: { passed?: boolean }) => c.passed === false)
        .map((c: { checkType?: string; name?: string }) => c.checkType ?? c.name ?? 'unknown'),
      artifactVersions: freshness
        ? { analysis: freshness.analysisArtifactVersion, html: freshness.htmlArtifactVersion }
        : undefined,
    });
  } catch (lfErr) {
    console.warn('[InquiryOrchestrator] Langfuse gate verdict failed (non-blocking):', lfErr);
  }

  // THINK-TANK FORM GRID (lever 8, shadow): deterministic checklist on the
  // final rendered HTML. Recorded for measurement — promotion to a gate
  // check happens only after ~10 stable live runs (same discipline as the
  // binary gate's shadow→decisive transition).
  try {
    const { evaluateThinkTankForm } = await import('./form-grid');
    const formGrid = evaluateThinkTankForm({
      html,
      fatalChallenges: typeof fatalChallenges === 'number' ? fatalChallenges : undefined,
      stats: pipeline.stats,
    });
    (pipeline.stats as Record<string, unknown>).thinkTankFormGrid = formGrid;
    console.log(`[InquiryOrchestrator] FORM GRID (shadow): ${formGrid.passed}/${formGrid.total} criteria — score ${formGrid.score}` +
      (formGrid.criteria.some(c => !c.passed)
        ? ` | failed: ${formGrid.criteria.filter(c => !c.passed).map(c => c.name).join(', ')}`
        : ''));
  } catch (formErr) {
    console.warn('[InquiryOrchestrator] FORM GRID evaluation failed (non-blocking):', formErr);
    recordDegradedStep(pipeline.stats as Record<string, unknown>, 'FORM_GRID_EVAL', formErr);
  }

  // BINARY CRITERIA JUDGE (lot E, shadow): 8 yes/no criteria graded
  // criterion-by-criterion by a DIFFERENT LLM family than the producer —
  // self-preference bias makes same-family rubric judges unreliable.
  // Shadow mode: verdicts are persisted for measurement; enforcement is
  // opt-in via NOMOSX_BINARY_JUDGE=enforce after shadow data justifies it.
  try {
    const { judgeBinaryCriteria, judgeBinaryCriteriaJury } = await import('./binary-criteria-judge');
    const { checkRenderedContract } = await import('./editorial-contract');
    const renderedContract = checkRenderedContract(html);
    (pipeline.stats as Record<string, unknown>).renderedContract = renderedContract;
    // Jury by default (3 families, per-criterion majority); NOMOSX_JUDGE_JURY=off
    // restores the single judge.
    const judgeFn = process.env.NOMOSX_JUDGE_JURY === 'off' ? judgeBinaryCriteria : judgeBinaryCriteriaJury;
    const producerFamily =
      ((pipeline.stats.analysis as Record<string, any> | undefined)?._meta?.producerFamily as string | undefined) ??
      ((pipeline.stats.analysis as Record<string, any> | undefined)?._producerFamily as string | undefined);
    const judgeResult = await judgeFn({
      html,
      question,
      producerFamily: producerFamily as any,
      runId: pipeline.pipelineRunId ?? undefined,
      context: {
        trustScore, qualityScore,
        requiredElements: (pipeline.stats as any).requiredElements,
        renderedContract: { present: renderedContract.present, missing: renderedContract.missing },
        swarmHealth: (pipeline.stats as any).swarmHealth,
        centralScenarioSelectedBy: (pipeline.stats.centralScenario as any)?.selectedBy,
        degradedSteps: Array.isArray((pipeline.stats as any).degradedSteps) ? (pipeline.stats as any).degradedSteps.length : 0,
      },
    });
    if (judgeResult) {
      (pipeline.stats as Record<string, unknown>).binaryCriteriaJudge = {
        ...judgeResult,
        mode: 'shadow',
        enforce: process.env.NOMOSX_BINARY_JUDGE === 'enforce',
      };
      const failed = judgeResult.criteria.filter(c => !c.passed).map(c => c.id);
      console.log(`[InquiryOrchestrator] BINARY JUDGE (${judgeResult.judgeProvider ?? '?'}/${judgeResult.judgeFamily ?? '?'} vs producer ${producerFamily ?? '?'}): ${judgeResult.passedCount}/${judgeResult.total} — ${failed.length ? `failed: ${failed.join(', ')}` : 'all passed'}${judgeResult.error ? ` | error: ${judgeResult.error}` : ''}`);
    }
  } catch (judgeErr) {
    console.warn('[InquiryOrchestrator] BINARY JUDGE failed (non-blocking):', judgeErr);
    recordDegradedStep(pipeline.stats as Record<string, unknown>, 'BINARY_JUDGE', judgeErr);
  }

  // Terminal-reject runs render a degraded brief template: citationCoverage
  // measures [SRC-N] tags the template never emits (reads 0%) and trustScore
  // collapses because whole evaluator families were skipped upstream. Both
  // are measurement artifacts, not artifact quality — mark them n/a so they
  // don't pollute run statistics (previously recorded as real 0s).
  const terminalReject = !!(pipeline.stats as Record<string, any>).terminalReject;
  if (terminalReject) {
    ((pipeline.stats as Record<string, unknown>).publicationGate as Record<string, unknown>).measurementContext = 'terminal_reject';
    ((pipeline.stats as Record<string, unknown>).publicationGate as Record<string, unknown>).coverageNa = true;
    ((pipeline.stats as Record<string, unknown>).publicationGate as Record<string, unknown>).trustNa = true;
  }
  console.log(`[InquiryOrchestrator] Gate: decision=${gate.decision} | Readiness: ok=${readiness.ok} | trust=${terminalReject ? 'n/a(terminal-reject)' : trustScore} quality=${qualityScore} coverage=${terminalReject ? 'n/a(terminal-reject)' : `${Math.round((citationCoverage || 0) * 100)}%`}`);

  const minTrust = req.minTrustScore ?? 65;
  // Adaptive trust: if enrichment reasoner found evidence sufficient (score ≥ 70),
  // lower trust threshold by 5 — emerging topics may have slightly lower trust
  // due to novelty but still be well-grounded
  const enrichmentStats = pipeline.stats.enrichmentReasoner as Record<string, unknown> | undefined;
  const enrichmentSufficiency = typeof enrichmentStats?.sufficiencyScore === 'number'
    ? enrichmentStats.sufficiencyScore as number
    : undefined;
  const adaptiveMinTrust = enrichmentSufficiency !== undefined && enrichmentSufficiency >= 70
    ? Math.max(55, minTrust - 5)
    : minTrust;
  let status: InquiryPublishStatus = "held";

  // Use revised DA verdict if triangular judge overrode
  const effectiveDaVerdict = triangularOverride
    ? (pipeline.stats.triangularJudge as Record<string, unknown> | undefined)?.revisedVerdict as string | undefined
    : daVerdict;

  // Minimum viable trust — below this, quality is genuinely insufficient
  const MIN_VIABLE_TRUST = 55;

  // Sprint 31 + S36: publication is conditional on the artifact being
  // DEFENSIBLE, not on hitting the composite bar. The default is still
  // strict for the main tiers, but a gate 'hold' whose ONLY failure is the
  // trust_score band publishes as a labeled preliminary assessment —
  // silence on a viable corpus is a wasted run, and a calibrated position
  // is a legitimate think-tank genre. Opt-out via
  // NOMOSX_ALLOW_MODERATE_PUBLISH=0. The validated reserve stays strict:
  // certifyForReserve re-evaluates the clean gate and rejects these anyway.
  // Preliminary tier is opt-in (repasse 2026-11-14): publishing below the
  // trust bar is a deliberate experiment, not a default — fail closed.
  const allowModeratePublish = process.env.NOMOSX_ALLOW_MODERATE_PUBLISH === "1";
  const moderateTier = allowModeratePublish && effectiveDaVerdict !== "reject" && isModerateTierEligible({
    gate, readiness, trustScore, qualityScore, adaptiveMinTrust,
    minViableTrust: MIN_VIABLE_TRUST,
  });

  // 'revise' means only soft checks failed — but some soft checks carry real
  // signal (fatal_challenges, devils_advocate, claim_citation_density). The
  // composite trust score must not override an adversarial or evidence-
  // boundary failure: publish only when every failed check is stylistic.
  const SOFT_REVISE_CHECKS = new Set(['novlangue_density', 'quality_score', 'length_density']);
  const reviseFailures = (gate.checks ?? []).filter((c) => !c.passed).map((c) => c.checkType);
  const reviseIsStylisticOnly = reviseFailures.length > 0
    && reviseFailures.every((t) => SOFT_REVISE_CHECKS.has(t));

  // Priority 1: Gate says publish + readiness OK + trust sufficient → publish
  if (gate.decision === "publish" && readiness.ok && trustScore >= adaptiveMinTrust) {
    status = "published";
  }
  // Priority 2: Gate says revise but metrics are strong → publish with DA advisory
  else if (gate.decision === "revise" && readiness.ok && trustScore >= adaptiveMinTrust + 5 && reviseIsStylisticOnly) {
    status = "published";
  }
  // Priority 2b — CALIBRATED TIER: gate 'hold' whose ONLY failure is the
  // trust band → publish as labeled preliminary assessment. The prior
  // version of this branch required gate.decision !== 'hold', which could
  // never fire: trust < 65 hard-fails the trust_score check → always 'hold'
  // (dead code). The tier now inspects the failed checks directly.
  else if (moderateTier) {
    status = "published";
    console.log(`[InquiryOrchestrator] PRELIMINARY ASSESSMENT published: trust ${trustScore} in moderate zone [${MIN_VIABLE_TRUST}-${adaptiveMinTrust - 1}] — every integrity check passed, sole failure is the composite trust bar`);
  }
  // Priority 3: DA reject with low trust → review (DA concern validated by weak metrics)
  else if (effectiveDaVerdict === "reject" && trustScore < adaptiveMinTrust + 5) {
    status = "review";
  }
  // Priority 4: Sign-off not approved → draft
  else if (signOff && !signOff.approved) {
    status = "draft";
  }
  // Priority 5: Gate revise or readiness not OK → held (but only if trust < MIN_VIABLE_TRUST)
  else if ((gate.decision === "revise" || !readiness.ok) && trustScore < MIN_VIABLE_TRUST) {
    status = "held";
  }
  // Priority 6: Trust too low → draft
  else if (trustScore < MIN_VIABLE_TRUST) {
    status = "draft";
  }

  if (signOff && !signOff.approved) {
    status = "draft";
  } else if ((gate.decision === "hold" || !readiness.ok) && !moderateTier) {
    status = "held";
  }

  // ── FORESIGHT INTEGRITY HOLD ──
  // A piece that carries a central scenario publishes only when that
  // scenario was elected by a healthy swarm over chain-derived cells. The
  // legacy path (arbiter-priced scenarios) is retained for diagnosis but can
  // no longer reach readers. Opt-out: NOMOSX_REQUIRE_SWARM_ELECTION=0.
  if (
    status === "published" &&
    process.env.NOMOSX_REQUIRE_SWARM_ELECTION !== "0" &&
    pipeline.stats.centralScenarioRequired === true
  ) {
    let failedForesight = binaryChecks.filter(
      c => (c.id === 'scenarios_from_chain' || c.id === 'swarm_healthy') && !c.passed,
    );
    // OPT-IN editorial policy (default OFF — an operator decision, not a
    // bug fix): a forecast note whose causal chain is too thin to build
    // electable scenario cells can still publish its VOTED question
    // probability. Conditions: the bound thesis is the forecast, the
    // question ballot is healthy, and the only failed foresight check is the
    // missing chain election. Recorded as electionHoldWaived.
    if (
      process.env.NOMOSX_QUESTION_BALLOT_ELECTION === '1' &&
      failedForesight.length === 1 && failedForesight[0].id === 'scenarios_from_chain' &&
      (pipeline.stats.thesisBinding as { origin?: string } | undefined)?.origin === 'forecast' &&
      (pipeline.stats.chainScenarios as { reason?: string } | undefined)?.reason === 'insufficient_uncertainties'
    ) {
      ((pipeline.stats as Record<string, unknown>).publicationGate as Record<string, unknown>).electionHoldWaived = {
        reason: 'question_ballot_election', detail: failedForesight[0].detail,
      };
      console.log('[InquiryOrchestrator] election hold waived — healthy question ballot, thin causal chain (NOMOSX_QUESTION_BALLOT_ELECTION=1)');
      failedForesight = [];
    }
    if (failedForesight.length > 0) {
      status = "held";
      ((pipeline.stats as Record<string, unknown>).publicationGate as Record<string, unknown>).electionHold = {
        failed: failedForesight.map(c => ({ id: c.id, detail: c.detail })),
      };
      console.log(`[InquiryOrchestrator] HELD — no valid swarm election: ${failedForesight.map(c => `${c.id} (${c.detail})`).join('; ')}`);
    }
  }

  // ── BINARY JUDGE HOLD (enforce mode only) ──
  // Shadow by default; NOMOSX_BINARY_JUDGE=enforce turns a failed
  // cross-family criteria verdict into a hold on an otherwise-publishable run.
  if (status === "published" && process.env.NOMOSX_BINARY_JUDGE === 'enforce') {
    const bj = (pipeline.stats as Record<string, any>).binaryCriteriaJudge as
      { allPassed?: boolean; criteria?: Array<{ id: string; passed: boolean }> } | undefined;
    if (bj && bj.allPassed === false) {
      const failed = (bj.criteria ?? []).filter(c => !c.passed).map(c => c.id);
      status = "held";
      ((pipeline.stats as Record<string, unknown>).publicationGate as Record<string, unknown>).binaryJudgeHold = { failed };
      console.log(`[InquiryOrchestrator] HELD — binary criteria judge failed: ${failed.join(', ')}`);
    }
  }

  // ── REHEARSAL HOLD ──
  // NOMOSX_FREE_RUN routes every LLM call to the free cascade and drops
  // embeddings and paid retrieval: it exercises the plumbing, it does not
  // produce a note fit for readers. A rehearsal never publishes.
  if (status === "published" && isFreeRun() && process.env.NOMOSX_FREE_RUN_ALLOW_PUBLISH !== "1") {
    status = "held";
    ((pipeline.stats as Record<string, unknown>).publicationGate as Record<string, unknown>).rehearsalHold = true;
    console.log(`[InquiryOrchestrator] HELD — free-run rehearsal (set NOMOSX_FREE_RUN_ALLOW_PUBLISH=1 to override)`);
  }

  // Render the calibration badge into the artifact itself — the reader must
  // see the confidence tier on the page, not just in metadata.
  if (status === "published" && moderateTier) {
    html = injectModerateConfidenceBanner(html, trustScore, adaptiveMinTrust);
  }

  // Infra-vs-evidence attribution: a retrieval-related hold during a provider
  // outage is a retryable infrastructure event, not a verdict on the topic.
  // Postmortems and eval:runs must distinguish the two — without this, every
  // degraded-provider cycle reads as "no evidence exists".
  if (status !== "published") {
    try {
      const { getProviderHealthReport } = await import("./provider-health-tracker");
      const health = await getProviderHealthReport();
      const down = health.filter(h => h.status === "blacklisted" || h.consecutiveFailures >= 3);
      const depthFailed = gate.checks.some(c => c.checkType === "source_depth" && !c.passed);
      (pipeline.stats as Record<string, unknown>).providerHealthAtGate = {
        providersTotal: health.length,
        providersDown: down.length,
        downList: down.map(h => h.provider),
        holdCause: depthFailed && down.length >= Math.max(3, Math.ceil(health.length * 0.3))
          ? "infrastructure" : depthFailed ? "evidence" : "quality",
        capturedAt: new Date().toISOString(),
      };
      if (depthFailed && down.length > 0) {
        console.log(`[InquiryOrchestrator] HOLD attribution: source_depth failed with ${down.length}/${health.length} providers down → ${(pipeline.stats as any).providerHealthAtGate.holdCause}`);
      }
    } catch { /* non-blocking telemetry */ }
  }

  const publicId = pipeline.inquiry.slug;
  let reserve: ReturnType<typeof certifyForReserve> | undefined;
  // Moderate-tier artifacts publish directly — the reserve is the validated
  // tier and its certificate re-evaluates the strict gate, which a
  // trust-band piece cannot pass.
  if (req.delivery === 'reserve' && status === 'published' && !moderateTier) {
    // Certify the artifact the gate+readiness actually evaluated — the
    // revision round may have replaced pipeline.html, and assessment.gateInput
    // binds the exact evaluated html, so a revised publishable artifact is
    // certifiable too.
    try {
      reserve = certifyForReserve({
        title: pipeline.inquiry.title, html, type: pubType, sourceIds, trustScore, qualityScore,
        citationCoverage: gate.metrics.citationCoverage,
      }, assessment.gateInput, { publicId, briefId: pipeline.briefId! });
      status = 'ready';
    } catch (reserveErr) {
      console.warn('[InquiryOrchestrator] Reserve certification failed — holding:', reserveErr);
      status = 'held';
    }
  }
  // ── PUBLISHABLE CORE — measurement-mode salvage pass ──
  // Research-team logic: a team never walks away empty-handed — it extracts
  // the strongest claim the evidence strictly supports. This pass runs on
  // every non-published terminal outcome and RECORDS what it would salvage
  // (stats.publishableCore) without mutating the artifact. Promotion to the
  // active rewrite+rebind path happens only after measured verdicts on live
  // runs prove the extraction sound — repo discipline (form-grid precedent).
  if (status !== 'published' && status !== 'ready') {
    try {
      const { extractPublishableCore } = await import('./publishable-core');
      const readingsList = Array.isArray((pipeline as any).readings) ? (pipeline as any).readings : [];
      // ReadingResultV3 carries no title/abstract — the evidentiary atoms ARE
      // the content: claims/results/keyContributions extracted per source.
      // That is richer salvage material than abstracts: the core extraction
      // reasons over what the corpus actually demonstrated.
      const evidenceDigest = readingsList
        .slice(0, 20)
        .map((r: any, i: number) => {
          const claims = (Array.isArray(r?.claims) ? r.claims : []).slice(0, 3).join(' | ').slice(0, 300);
          const results = (Array.isArray(r?.results) ? r.results : []).slice(0, 2).join(' | ').slice(0, 200);
          const parts = [`[${i + 1}] ${String(r?.sourceId ?? '').slice(0, 60)}`];
          if (claims) parts.push(`claims: ${claims}`);
          if (results) parts.push(`results: ${results}`);
          return parts.length > 1 ? parts.join(' — ') : '';
        })
        .filter(Boolean)
        .join(' ');
      const binding = (pipeline.stats as any)?.thesisBinding ?? {};
      const salvage = await extractPublishableCore({
        question,
        boundThesis: binding.thesis ?? binding.boundThesis ?? binding.claim ?? undefined,
        forecastQuestion: (pipeline.stats as any)?.forecastQuestion,
        failedChecks: (gate.checks ?? []).filter((c) => !c.passed).map((c) => c.checkType),
        trustScore, qualityScore,
        evidenceDigest,
        runId: pipeline.stats?.runId as string | undefined,
      });
      if (salvage) {
        (pipeline.stats as Record<string, unknown>).publishableCore = salvage;
        console.log(`[InquiryOrchestrator] PUBLISHABLE CORE (measurement): salvageable=${salvage.salvageable} scope=${salvage.scopeRelation ?? '-'} tier=${salvage.suggestedTier ?? '-'} — "${(salvage.coreClaim ?? salvage.rejectReason ?? '').slice(0, 90)}"`);
      }
    } catch { /* salvage measurement is non-blocking by contract */ }
  }

  const dbStatus = resolveDbStatus(status);

  // 6. Persist (atomic: publication + brief link) — with DB retry for connection drops
  console.log(`[InquiryOrchestrator] Persisting publication: status=${status} trust=${trustScore} quality=${qualityScore} dbStatus=${dbStatus}`);
  // Detached scope: the dispatch deadline exists to stop paid research work,
  // not to roll back an evaluated artifact mid-commit (S32: a deadline firing
  // during this tx turned a completed HELD into 'failed' and lost the row).
  const publication = await withExecutionDetached(() =>
    withDbRetry(() =>
    prisma.$transaction(async (tx) => {
    assertExecutionActive();
    const pub = await tx.thinkTankPublication.create({
      data: {
        verticalId: vertical.id,
        signalId: req.signalId,
        type: pubType,
        title: stripPgUnsafeControls(pipeline.inquiry.title),
        html: stripPgUnsafeControls(html),
        wordCount,
        trustScore,
        qualityScore,
        citationCoverage: gate.metrics.citationCoverage,
        claimCount: gate.metrics.claimCount,
        factClaimCount: gate.metrics.claimCount,
        citedClaimCount: gate.metrics.citedClaimCount,
        sourceIds,
        status: dbStatus,
        language: pubLang,
        publishedAt: status === "published" ? new Date() : null,
        publicId: status === "published" ? publicId : undefined,
        criticalLoopResult: toJsonSafe({
          ...req.metadata,
          architecture: "inquiry-orchestrator-v1",
          reserve,
          productionCostUsd: costUsd,
          source: req.source,
          briefId: pipeline.briefId,
          pipelineRunId: pipeline.pipelineRunId,
          inquiryId: pipeline.inquiry.id,
          depth,
          format: pipeline.format,
          domain: req.domain,
          reviewRequired: status === "review",
          publicationGate: gate,
          publicationReadiness: readiness,
          centralScenario: pipeline.stats.centralScenario,
          centralScenarioRequired: pipeline.stats.centralScenarioRequired,
          devilsAdvocateVerdict: daVerdict,
          // Moderate confidence warning — published with lower trust score
          confidenceWarning: status === "published" && trustScore >= 55 && trustScore < adaptiveMinTrust
            ? { level: "moderate", trustScore, threshold: adaptiveMinTrust, message: "Moderate confidence — published with quality warning" }
            : undefined,
          // Quality loop result — post-render retry that boosted trust score
          qualityLoop: (pipeline.stats as any)?.qualityLoop,
          // Revision round — gate-driven self-repair actions + gate transition
          revision: (pipeline.stats as any)?.revision,
          signOff: signOff
            ? {
                researcher: signOff.researcherName,
                decision: signOff.decision,
                confidence: signOff.confidence,
                comments: signOff.comments,
              }
            : undefined,
          stats: pipeline.stats,
          question: pipeline.inquiry.question,
          ...buildForesightPersistPayload(pipeline.lineage, pipeline.inquiry),
          foresightRun: (pipeline.lineage as Record<string, unknown>).foresightRun,
        }) as unknown as Prisma.InputJsonValue,
      },
    });

    if (status === "published") {
      await tx.brief.update({
        where: { id: pipeline.briefId! },
        // Sync the brief row with the FINAL artifact — revisions, regen and
        // the moderate-confidence banner all mutate `html` after the brief
        // was first written; readers of brief.html otherwise see a stale
        // pre-revision draft that diverges from the published record.
        data: {
          publicId,
          publishedAt: new Date(),
          html: stripPgUnsafeControls(html),
          trustScore,
          qualityScore,
        },
      });
    }

    // OT-8: link publication → pipeline run. The table existed but had zero
    // writers, leaving every publication orphaned from its run record.
    await Promise.resolve(tx.thinkTankPublicationRun?.create({
      data: {
        publicationId: pub.id,
        correlationId: pipeline.pipelineRunId ?? pub.id,
        status: "COMPLETED",
        steps: [
          {
            step: "inquiry-pipeline",
            status,
            gateDecision: gate.decision,
            trustScore,
            qualityScore,
            costUsd,
          },
        ] as unknown as Prisma.InputJsonValue,
        finishedAt: new Date(),
        duration: typeof (pipeline.stats as any)?.durationMs === "number" ? (pipeline.stats as any).durationMs : undefined,
        tokensUsed:
          (Number((pipeline.stats as any)?.totalTokensIn) || 0) +
          (Number((pipeline.stats as any)?.totalTokensOut) || 0),
        costUsd,
      },
    })).catch(() => {});

    return pub;
  }, { timeout: 30_000 })
    )
  );

  console.log(
    `[InquiryOrchestrator] ${status.toUpperCase()} pub=${publication.id} brief=${pipeline.briefId} trust=${trustScore}`
  );

  // OT-8 follow-up: persist post-gate stats onto pipelineRun.steps. The
  // persistence tail serialized steps BEFORE the gate ran, so publicationGate,
  // revision, regeneration, formGrid and degradedSteps were only reachable
  // via criticalLoopResult.stats — replay-run's recordedGate read always saw
  // undefined and HELD runs had no reconstructible gate record.
  try {
    if (pipeline.pipelineRunId) {
      const orchDecisions = (pipeline.stats as any)?.orchestrator?.decisions;
      await withDbRetry(() =>
        prisma.pipelineRun.update({
          where: { id: pipeline.pipelineRunId! },
          data: {
            steps: toJsonSafe({
              ...(pipeline.stats as Record<string, unknown>),
              orchestrator: { ...((pipeline.stats as any).orchestrator ?? {}), decisions: orchDecisions ?? [] },
              inquiryStatus: status,
              publicationId: publication.id,
            }) as Prisma.InputJsonValue,
          },
        })
      );
    }
  } catch (stepsErr) {
    console.warn('[InquiryOrchestrator] post-gate steps persist failed (non-blocking):', stepsErr);
    recordDegradedStep(pipeline.stats as Record<string, unknown>, 'POST_GATE_STEPS_PERSIST', stepsErr);
  }

  // ── EXPERIENCE BANK (post-gate) — learning must see the FINAL verdict.
  // extractExperience moved here from persistence-tail: in-flight trust is
  // not the outcome — a held run's lessons must carry the hold reasons and
  // the diagnosis codes, not just mid-pipeline scores. Detached: a durability
  // write, not research work; the dispatch scope may already be closed.
  let postGateJobs: Promise<unknown>[] = [];
  // Learning-write freeze (audit #11): experience-bank writes frozen until
  // replay proves the meta-learner earns its keep.
  const learningEnabled = (await import('./learning-gate')).learningWritesEnabled();
  if (learningEnabled) try {
    const { extractExperience } = await import('./knowledge-infrastructure');
    const experienceJob = withExecutionDetached(() => extractExperience(question.slice(0, 100), question, {
      outcome: {
        status,
        gateDecision: gate.decision,
        gateReasons: gate.reasons.slice(0, 6),
        diagnosisCodes: (gate.diagnoses ?? []).map(d => d.code),
        readinessOk: readiness.ok,
        moderateTier: moderateTier === true,
        trustScore,
        qualityScore,
      },
      scout: pipeline.stats.scout ? { found: (pipeline.stats.scout as any).found || 0 } : null,
      intelligentScout: pipeline.stats.intelligentScout ? { diversityScore: (pipeline.stats.intelligentScout as any).diversityScore, scenarioRichness: (pipeline.stats.intelligentScout as any).scenarioRichness } : null,
      critic: pipeline.stats.critic ? { verdict: (pipeline.stats.critic as any).verdict, score: (pipeline.stats.critic as any).overallScore, topFindings: (pipeline.stats.critic as any).findings?.slice?.(0, 3) } : null,
      criticPanel: pipeline.stats.criticPanel ? { score: (pipeline.stats.criticPanel as any).overallScore } : null,
      devilsAdvocate: da ? {
        verdict: da.verdict, publishability: (da as any).publishabilityScore,
        killShot: (da as any).killShot, challenges: (da as any).stats?.totalChallenges,
        topChallenges: (da as any).topChallenges,
      } : null,
      structuralEditor: pipeline.stats.structuralEditor ? { score: (pipeline.stats.structuralEditor as any).overallScore } : null,
      outlineCritic: pipeline.stats.outlineCritic ? { coverage: (pipeline.stats.outlineCritic as any).coverageScore, missing: (pipeline.stats.outlineCritic as any).missingDimensions?.slice?.(0, 4) } : null,
      rank: pipeline.stats.rank ? { avgQuality: (pipeline.stats.rank as any).avgQuality, kept: (pipeline.stats.rank as any).kept } : null,
    })).catch(() => {});
    postGateJobs.push(experienceJob);
    console.log(`[InquiryOrchestrator] EXPERIENCE BANK: post-gate extraction queued (${status})`);
  } catch { /* Non-blocking */ }

  // Persist structured quality checks (ThinkTankQualityCheck) for audit trail
  await persistQualityChecks(
    publication.id,
    gate,
    readiness,
    // OT-fix: the DA report field is `publishabilityScore`, not `score` —
    // reading `.score` made this check structurally dead (always undefined→0).
    daVerdict ? { verdict: daVerdict, score: ((da as Record<string, unknown>)?.publishabilityScore ?? (da as Record<string, unknown>)?.score) as number | undefined } : null,
    signOff ?? null,
    trustScore,
    qualityScore
  ).catch(
    (err) => console.warn('[InquiryOrchestrator] QualityCheck persist failed (non-blocking):', err)
  );

  const foresightPayload = buildForesightPersistPayload(pipeline.lineage, pipeline.inquiry);
  if (foresightPayload.foresight || pipeline.lineage.foresightRun) {
    // Audit enrichment only — a deadline firing here must NOT discard the
    // persisted publication above (post-persist failure counted the item
    // "failed" even though the pub row was already committed).
    await persistForesightRun({
      publicationId: publication.id,
      briefId: pipeline.briefId!,
      lineage: pipeline.lineage as Record<string, unknown>,
      bundle: foresightPayload.foresight as ForesightBundle | undefined,
    }).catch((err) =>
      console.warn('[InquiryOrchestrator] Foresight persist failed (non-blocking):', err)
    );
  }

  // Cassette modes (record/replay): the detached post-gate LLM work MUST land
  // inside the recorded/replayed window. At record, process exit raced past
  // it — the calls were never taped; at replay they issued anyway → misses.
  // Serialize execution so both sides see one deterministic call order.
  // Live mode is unchanged: fire-and-forget.
  const { getLlmCassetteMode } = await import('../llm/cassette');
  const cassetteSerial = getLlmCassetteMode() !== 'live';
  if (cassetteSerial) for (const job of postGateJobs) await job;

  // ── ACE PLAYBOOK CURATION (non-blocking, fire-and-forget) ──
  // The run's outcome is now known — distill durable lessons into each
  // council role's evolving playbook (injected into runExpertAnalysis prompts)
  // and upvote the advice that held on a published run. Gate diagnoses give
  // typed failure material; revision actions record what repair worked.
  // Skipped in replay: pure learning side-effect (DB writes already guarded),
  // and its prompts embed live playbook state that legitimately drifts between
  // record and replay — the calls can only miss.
  const playbookJob = getLlmCassetteMode() === 'replay' ? Promise.resolve(0) : (async () => {
    // Fire-and-forget by design — the dispatch scope can legally close right
    // after persist, so run detached or curation dies with 'scope closed'.
    return await withExecutionDetached(async () => { try {
      const { curatePlaybook } = await import('./playbook');
      const { detectRelevantExperts } = await import('./phd-researcher');
      const domains = detectRelevantExperts(question).slice(0, 6);
      const lessons = [
        ...(gate.diagnoses ?? []).map((d) => d.fix),
        ...(((pipeline.stats as Record<string, unknown>).revision as { actions?: string[] } | undefined)?.actions ?? []),
      ];
      const failurePatterns: Record<string, number> = {};
      for (const c of gate.checks ?? []) {
        if (!c.passed) failurePatterns[c.checkType] = (failurePatterns[c.checkType] ?? 0) + 1;
      }
      const outcome = status === "published" ? "published" : "held";
      let jobCost = 0;
      for (const domain of domains) {
        const r = await curatePlaybook(`council:${domain}`, { lessons, failurePatterns, outcome });
        jobCost += r.costUsd ?? 0;
        if (r.added > 0 || r.upvoted > 0) {
          console.log(`[PLAYBOOK] council:${domain} — +${r.added} bullet(s), ${r.upvoted} upvote(s)`);
        }
      }
      return jobCost;
    } catch (err) {
      console.warn(`[PLAYBOOK] curation failed (non-blocking):`, err);
      return 0;
    } });
  })();
  postGateJobs.push(playbookJob);

  // Post-gate LLM spend (experience extraction, playbook curation) is REAL
  // money — awaiting the detached jobs (they survive scope close by design)
  // lets costUsd reflect the true run cost, so the dispatcher's budget
  // accounting doesn't systematically under-count every item. Bounded: a
  // hung post-gate call must not stall the dispatch loop — the job keeps
  // running detached and its spend lands in the pipeline run's own ledger.
  let postGateCostUsd = 0;
  const POST_GATE_WAIT_MS = Number(process.env.POST_GATE_COST_WAIT_MS ?? 120_000);
  for (const job of postGateJobs) {
    const jobCost = await Promise.race([
      job.catch(() => 0),
      new Promise<0>(resolve => {
        // setTimeout can be absent in embedded/test environments where a fake
        // clock was partially uninstalled — degrade to an immediate resolve
        // rather than rejecting the race and crashing the dispatch loop.
        if (typeof setTimeout !== 'function') return resolve(0);
        const t = setTimeout(() => resolve(0), POST_GATE_WAIT_MS);
        t.unref?.();
      }),
    ]);
    postGateCostUsd += typeof jobCost === 'number' ? jobCost : (jobCost as { costUsd?: number })?.costUsd ?? 0;
  }
  costUsd += postGateCostUsd;

  return {
    status,
    inquiry: {
      ...pipeline.inquiry,
      status: status === "published" ? "published" : status === "review" ? "reviewing" : "reviewing",
      slug: publication.publicId ?? pipeline.inquiry.slug,
    },
    briefId: pipeline.briefId!,
    publicationId: publication.id,
    publicId: publication.publicId ?? undefined,
    signalId: publication.signalId,
    trustScore,
    qualityScore,
    wordCount,
    costUsd,
    durationMs: Date.now() - started,
    gate,
    readinessOk: readiness.ok,
    pipeline,
  };
}

/** Run pipeline only — no persist (preview / diagnostics). */
export async function runInquiryOnly(
  input: RunInquiryPipelineInput
): Promise<InquiryPipelineResult> {
  return runInquiryPipeline(input);
}

/**
 * Persist structured quality checks for audit trail.
 * Creates ThinkTankQualityCheck records for each gate criterion.
 */
async function persistQualityChecks(
  publicationId: string,
  gate: { metrics?: Record<string, number>; decision?: string },
  readiness: { ok?: boolean; checks?: Array<{ name: string; ok: boolean; detail?: string }> },
  daVerdict: { score?: number; verdict?: string } | null,
  signOff: { researcherName?: string; decision?: string; confidence?: number } | null,
  trustScore: number,
  qualityScore: number
): Promise<void> {
  const checks: Array<{
    publicationId: string;
    checkType: string;
    passed: boolean;
    score: number;
    details: Record<string, unknown>;
  }> = [];

  // THRESHOLD checks
  checks.push({
    publicationId,
    checkType: "THRESHOLD",
    passed: trustScore >= 65,
    score: trustScore,
    details: { checkName: "trust_score", threshold: 65, detail: `Trust score ${trustScore} (min 65)` },
  });
  checks.push({
    publicationId,
    checkType: "THRESHOLD",
    passed: qualityScore >= 72,
    score: qualityScore,
    details: { checkName: "quality_score", threshold: 72, detail: `Quality score ${qualityScore} (min 72)` },
  });

  // CITATION checks — threshold aligned with the actual gate
  // (UNIFORM_MIN_CITATION = 50%); the old 60% made the audit trail report
  // failures the gate never enforced.
  const citationCoverage = (gate.metrics?.citationCoverage ?? 0) * 100;
  checks.push({
    publicationId,
    checkType: "CITATION",
    passed: citationCoverage >= 50,
    score: Math.round(citationCoverage),
    details: { checkName: "citation_coverage", threshold: 50, detail: `Citation coverage ${citationCoverage.toFixed(1)}% (min 50%)` },
  });

  // ADVERSARIAL checks (devil's advocate)
  if (daVerdict) {
    checks.push({
      publicationId,
      checkType: "ADVERSARIAL",
      passed: (daVerdict.score ?? 0) >= 40,
      score: daVerdict.score ?? 0,
      details: { checkName: "devils_advocate", threshold: 40, detail: `Devil's advocate score ${daVerdict.score} (${daVerdict.verdict ?? "unknown"})` },
    });
  }

  // METHODOLOGY checks (sign-off)
  if (signOff) {
    checks.push({
      publicationId,
      checkType: "METHODOLOGY",
      passed: signOff.decision === "approve",
      score: signOff.confidence ?? 0,
      details: { checkName: "researcher_signoff", threshold: 50, detail: `Sign-off by ${signOff.researcherName}: ${signOff.decision} (confidence ${signOff.confidence})` },
    });
  }

  // CALIBRATION checks
  checks.push({
    publicationId,
    checkType: "CALIBRATION",
    passed: gate.decision === "publish",
    score: gate.decision === "publish" ? 100 : 0,
    details: { checkName: "publication_gate_decision", threshold: 100, detail: `Gate decision: ${gate.decision}` },
  });

  // QUALITY checks from readiness
  if (readiness.checks) {
    for (const check of readiness.checks) {
      checks.push({
        publicationId,
        checkType: "QUALITY",
        passed: check.ok,
        score: check.ok ? 100 : 0,
        details: { checkName: check.name, threshold: 100, detail: check.detail || `${check.name}: ${check.ok ? "pass" : "fail"}` },
      });
    }
  }

  await prisma.thinkTankQualityCheck.createMany({
    data: checks.map((c) => ({
      publicationId: c.publicationId,
      checkType: c.checkType,
      passed: c.passed,
      score: c.score,
      details: toJsonSafe(c.details) as unknown as Prisma.InputJsonValue,
    })),
  });

  console.log(`[QualityCheck] Persisted ${checks.length} quality checks for publication ${publicationId}`);
}
