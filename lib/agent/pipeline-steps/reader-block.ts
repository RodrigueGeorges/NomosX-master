/**
 * READER BLOCK — STEP 5: memory injection → parallel [reader V3, framing
 * (suppressed), quant, quant bridge] → stats → context compression →
 * evidence bank → fullText attach → orchestrator assess → self-correction
 * → DEEPEN → hypothesis judge → DPP synthesis → adaptive RAG →
 * round-table deliberation.
 *
 * `topSources` is mutated in place (fullText attach, DEEPEN). Everything
 * downstream needs is returned: readings + quant artifacts + the context
 * blocks that feed the analyst prompt.
 */

import { prisma } from '../../db';
import { assertExecutionActive } from '../../worker/execution-scope';
import { selfCorrectReader } from '../self-correction-integration';
import type { PipelineStep } from '../pipeline-progress';
import type { DomainExpertise } from '../researcher-kb/index';
import type { EvidenceBank } from '../evidence-bank';
import { recordDegradedStep } from '../degraded-steps';
import { buildMemoryInjection } from '../agent-memory';
import { isFreeRun } from '../../free-run';

export interface ReaderBlockDeps {
  topSources: any[];
  query: string;
  detectedDomain: string;
  isStrategic: boolean;
  runDeliberationStep: boolean;
  primedContext: any;
  stats: Record<string, any>;
  label: string;
  pipelineStart: number;
  pipelineRunId: string;
  durable: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
  emitProgress: (runId: string, step: PipelineStep, status: 'completed' | 'started' | 'failed' | 'skipped', message: string, metadata?: Record<string, any>) => void;
  addCost: (usd: number | undefined, step: string) => void;
  ctx: {
    setReaderExtracts: (readings: any[]) => void;
    recordAgentTiming: (agent: string, ms: number) => void;
    addFinding: (agent: string, type: 'gap' | 'warning' | 'insight' | 'recommendation', content: string, metadata?: Record<string, unknown>) => void;
  };
  orchState: {
    sourcesWithAbstract: number;
    sourcesWithFullText: number;
    iteration: number;
    maxIterations: number;
  };
  assessAfterReader: (state: any) => any;
  recordDecision: (state: any, decision: any) => void;
  quantDepth: 'none' | 'parametric' | 'io' | 'full' | undefined;
  parametricInput: any;
  /** Regeneration path: readings from the prior attempt — reused for sources
   * already extracted; only sources without a prior reading are fetched. */
  priorReadings?: unknown[];
  /** Replay path: the quant snapshot recorded with the frozen context — the
   * quant agent fetches live primary-data APIs (energy-charts, rte, …) whose
   * values drift between record and replay and would break cassette keys on
   * every prompt that embeds evidenceBlock (hypothesis judge, analyst, …). */
  frozenQuant?: { quant?: unknown; quantBridge?: unknown };
}

export interface ReaderBlockResult {
  readings: any[];
  framing: { hypotheses: any[]; keyUnknowns: string[]; costUsd: number };
  quant: any;
  quantBridge: any;
  readerMemoryBlock: string | undefined;
  evidenceBankBlock: string | undefined;
  evidenceBankRef: EvidenceBank | null;
  hypothesisVerdictBlock: string;
  dppContextBlock: string | null;
  roundTableBlock: string | null;
}

export async function runReaderBlock(deps: ReaderBlockDeps): Promise<ReaderBlockResult> {
  const {
    topSources, query, detectedDomain, isStrategic, runDeliberationStep,
    primedContext, stats, label, pipelineStart, pipelineRunId, durable,
    emitProgress, addCost, ctx, orchState, assessAfterReader, recordDecision,
    quantDepth, parametricInput,
  } = deps;

  // Per-stage budget (plan A.2): extraction may spend at most
  // READER_STAGE_BUDGET_MS (default 15min). Batches started past the budget
  // are skipped — downstream proceeds with the readings already extracted
  // rather than the run dying in the tail.
  const readerStageStart = Date.now();
  const READER_STAGE_BUDGET_MS = Number(process.env.NOMOSX_READER_STAGE_BUDGET_MS ?? 15 * 60_000);

  // ── STEP 5: READER V3 + FRAMING + QUANT (parallel) ──
  emitProgress(pipelineRunId, "READER", "started", `Deep extraction from ${topSources.length} sources...`);
  console.log(`${label} READER V3: deep extraction from ${topSources.length} sources (domain: ${detectedDomain})`);
  // -- STEP 5a: AGENT MEMORY INJECTION for READER --
  let readerMemoryBlock: string | undefined;
  try {
    const { captureInput } = await import('../frozen-inputs');
    const readerMemInj = await captureInput('memory:reader', () =>
      buildMemoryInjection("reader", detectedDomain as DomainExpertise, { maxLessons: 3, lookbackDays: 90, topicQuery: query }));
    if (readerMemInj.topLessons.length > 0) {
      readerMemoryBlock = readerMemInj.promptBlock;
      console.log(`${label} AGENT MEMORY (READER): ${readerMemInj.topLessons.length} lessons injected`);
    }
  } catch (err) { console.warn(`${label} AGENT MEMORY (READER): failed (non-blocking):`, err); }
  // READER runs in durable batches: the phase is the longest single step
  // (fetch + pdf-parse + LLM extract per source), and a crash mid-reader used
  // to lose everything back to the scout checkpoint. Each batch persists its
  // own checkpoint — a reclaim resumes at the first unfinished batch instead
  // of re-fetching the whole corpus, so repeated kills still converge.
  const READER_BATCH = 10;
  // Regeneration reuse: readings extracted by the prior attempt carry the same
  // evidence — re-fetching + re-extracting them is pure waste (~5-8min and the
  // embedding spend that pushed regens past their 25min child-scope cap). Only
  // sources lacking a prior reading (e.g. gap-fill additions) are extracted.
  const priorById = new Map<string, any>(
    (deps.priorReadings ?? [])
      .map((r: any) => [r?.sourceId, r] as const)
      .filter(([k]) => typeof k === 'string' && k.length > 0)
  );
  const priorReadingsBySourceId = priorById;
  // Free-run: the analyst only sees the top-10 corpus under free-tier request
  // caps — deep-reading 45 sources burns the daily TPM budget for context the
  // analyst never receives. Read the top-15 (small buffer vs the 10 shown).
  // Lot 2 corpus spec: read at most 25 sources in depth — evidence mass is
  // capped by rank order; deeper tail sources were never going to be read
  // anyway and burn extraction calls.
  const READ_CAP_MAX = Number(process.env.READER_READ_CAP ?? 25);
  const readCap = isFreeRun() ? topSources.slice(0, 15) : topSources.slice(0, READ_CAP_MAX);
  const sourcesToRead = readCap.filter((s: any) => !priorById.has(s.id));
  if (priorById.size > 0) {
    console.log(`${label} READER V3: reusing ${topSources.length - sourcesToRead.length}/${topSources.length} prior readings — extracting ${sourcesToRead.length} new source(s) only`);
  }
  const readInBatches = async () => {
    const { readerAgentV3 } = await import('../reader-agent-v3');
    const fresh: any[] = [];
    for (let b = 0; b < sourcesToRead.length; b += READER_BATCH) {
      // Dead scope → stop extracting: a timed-out run was observed marching
      // through every remaining batch before unwinding.
      assertExecutionActive();
      if (Date.now() - readerStageStart > READER_STAGE_BUDGET_MS) {
        console.log(`${label} READER BUDGET: ${Math.round((Date.now() - readerStageStart) / 60000)}min spent > ${READER_STAGE_BUDGET_MS / 60000}min cap — keeping ${fresh.length} extracted readings, skipping remaining batches`);
        stats.readerBudgetTruncated = true;
        break;
      }
      const batchIdx = b / READER_BATCH;
      const slice = sourcesToRead.slice(b, b + READER_BATCH);
      // Batch names carry a corpus fingerprint: with priorReadings reuse the
      // batch contents differ from the attempt-1 layout, and a bare positional
      // key would replay the wrong checkpoint on durable resume.
      const part = await durable(`reader:b${batchIdx}:${String(slice[0]?.id ?? 'x').slice(-6)}`, () =>
        readerAgentV3(slice, {
          enablePdf: true,
          // Free runs route every call through one freepool endpoint (Groq
          // free tier: ~8K TPM). 4-5 concurrent ~3K-token extractions
          // guaranteed a 429 storm — pace at 2 so requests stay under quota.
          maxConcurrency: isFreeRun() ? 2 : 4,
          // Free runs queue behind TPM pacing — a 120s per-source timeout
          // aborts extractions mid-queue, burning the LLM call AND the slot.
          timeout: isFreeRun() ? 300000 : isStrategic ? 180000 : undefined,
          domain: detectedDomain,
          memoryBlock: readerMemoryBlock,
        })
      );
      if (Array.isArray(part)) fresh.push(...part);
      emitProgress(
        pipelineRunId, "READER", "started",
        `Batch ${batchIdx + 1}/${Math.ceil(sourcesToRead.length / READER_BATCH)} — ${fresh.length}/${sourcesToRead.length} new sources extracted`
      );
    }
    // Merge in topSources order: reused readings first-match by sourceId, fresh
    // extractions appended for sources that had none.
    const freshById = new Map<string, any>(fresh.map((r: any) => [r.sourceId, r]));
    const merged = topSources.map((s: any) => priorReadingsBySourceId.get(s.id) ?? freshById.get(s.id)).filter(Boolean);
    // Fresh extractions keyed differently (defensive — reader should always
    // set sourceId, but fall back to appending any unaccounted readings).
    for (const r of fresh) if (!merged.includes(r)) merged.push(r);
    return merged;
  };

  // Forecast-aware retrieval query: fetcher selection and series ranking
  // regex-match the query text — without the forecast question appended,
  // "Will France's GDP contract in Q1 2027" fetches generic macro series
  // instead of the forecast's metric/actor (audit gap #1).
  const fqText = ((stats as any).forecastQuestion as string | undefined)?.trim() ?? '';
  const quantQuery = fqText ? `${query} — forecast target: ${fqText}` : query;

  const [readings, framingSettled, quantSettled, quantBridgeSettled] = await Promise.all([
    readInBatches(),
    // FRAMING: pre-registered hypotheses — load-bearing since S39: the judge
    // binds the analyst's central thesis to the best-supported one. Runs in
    // PARALLEL with extraction on purpose: hypotheses posed before readings
    // land cannot be motivated by them.
    import('../hypothesis-engine').then(m => m.framingAgent(quantQuery)).catch(async (err) => {
      const { assertExecutionActive } = await import('../../worker/execution-scope');
      assertExecutionActive(); // dead scope must abort, not degrade to unbound
      console.warn(`${label} FRAMING: failed (non-blocking):`, err);
      recordDegradedStep(stats, 'FRAMING', err);
      return { hypotheses: [] as any[], keyUnknowns: [] as string[], costUsd: 0 };
    }),
    // QUANT: fetch real numbers from T1 primary-data providers — frozen on
    // replay so the judge/analyst prompts embed the recorded evidenceBlock.
    deps.frozenQuant
      ? Promise.resolve((deps.frozenQuant.quant ?? { series: [], facts: [], evidenceBlock: '', chartData: [], fetchedProviders: [], durationMs: 0 }) as any)
      : import('../quant-agent').then(m => m.quantAgent(quantQuery, topSources)).catch((err) => {
        console.warn(`${label} QUANT: failed (non-blocking):`, err);
        recordDegradedStep(stats, 'QUANT', err);
        return { series: [], facts: [], evidenceBlock: '', chartData: [], fetchedProviders: [], durationMs: 0 };
      }),
    // QUANT BRIDGE: deterministic model layer (parametric costing + FIGARO IO multipliers)
    deps.frozenQuant
      ? Promise.resolve((deps.frozenQuant.quantBridge ?? { models: [] as any[], evidenceBlock: '', usedModels: [] as any[], durationMs: 0 }) as any)
      : import('../../quant/quant-bridge').then(m => m.runQuantBridge(quantQuery, {
        depth: quantDepth ?? (isStrategic ? 'io' : 'none'),
        parametricInput,
      })).catch((err) => {
        console.warn(`${label} QUANT BRIDGE: failed (non-blocking):`, err);
        recordDegradedStep(stats, 'QUANT_BRIDGE', err);
        return { models: [] as any[], evidenceBlock: '', usedModels: [] as any[], durationMs: 0 };
      }),
  ]);
  const framing = framingSettled;
  const quant = quantSettled;
  const quantBridge = quantBridgeSettled;

  // CHRONOS-2 forecast (opt-in): the quant-agent's primary-data series are
  // exactly what a zero-shot forecaster consumes. Appended as a [MODEL-N]
  // result so it flows into the analyst evidence block AND the computed
  // exhibit. Skipped under frozen replay (determinism) and when disabled.
  if (!deps.frozenQuant && process.env.NOMOSX_CHRONOS === '1' && Array.isArray(quant?.series) && quant.series.length > 0) {
    try {
      const { chronosForecast, chronosForecastToModelResult } = await import('../../quant/chronos-client');
      // Pick the series that bears on the QUESTION, then the longest. A long
      // but unrelated series (a policy rate under a minerals question) would
      // publish a precise-looking forecast of the wrong thing — no exhibit
      // is better than that one.
      const { passageContainment } = await import('../claim-passage-contract');
      const best = quant.series
        .filter((s: any) => Array.isArray(s?.points) && s.points.length >= 8)
        .map((s: any) => ({ s, rel: passageContainment(String(s.label ?? ''), quantQuery) }))
        .filter((x: any) => x.rel > 0)
        .sort((a: any, b: any) => b.rel - a.rel || b.s.points.length - a.s.points.length)[0]?.s;
      if (best) {
        const values = best.points.map((p: any) => Number(p.v)).filter((v: number) => Number.isFinite(v));
        const horizon = Math.min(12, Math.max(3, Math.floor(values.length / 4)));
        const fc = await chronosForecast(values, horizon);
        if (fc) {
          const { buildEvidenceBlock } = await import('../../quant/quant-bridge');
          const model = chronosForecastToModelResult(best, fc, quantBridge.models.length + 1);
          quantBridge.models.push(model);
          quantBridge.usedModels = [...new Set([...quantBridge.usedModels, 'chronos-forecast' as const])];
          quantBridge.evidenceBlock = buildEvidenceBlock(quantBridge.models);
          quantBridge.durationMs += fc.durationMs;
          console.log(`${label} CHRONOS-2: forecast on "${best.label}" (${values.length} pts → +${fc.horizon}) in ${fc.durationMs}ms`);
        }
      }
    } catch (err) {
      console.warn(`${label} CHRONOS: forecast failed (non-blocking):`, err);
      recordDegradedStep(stats, 'CHRONOS_FORECAST', err);
    }
  }

  stats.quantBridge = { models: quantBridge.models.length, kinds: quantBridge.usedModels, durationMs: quantBridge.durationMs };
  if (quantBridge.models.length > 0) console.log(`${label} QUANT BRIDGE: ${quantBridge.models.length} deterministic model(s) [${quantBridge.usedModels.join(', ')}]`);
  addCost(framing.costUsd, 'FRAMING');
  stats.framing = { hypotheses: framing.hypotheses.length, keyUnknowns: framing.keyUnknowns.length, costUsd: framing.costUsd };
  stats.quant = { series: quant.series.length, facts: quant.facts.length, providers: quant.fetchedProviders, durationMs: quant.durationMs };
  if (framing.hypotheses.length > 0) console.log(`${label} FRAMING: ${framing.hypotheses.length} hypotheses pre-registered`);
  if (quant.facts.length > 0) console.log(`${label} QUANT: ${quant.facts.length} machine-verified facts from ${quant.fetchedProviders.join(', ')}`);
  const fullTextCount = readings.filter(r => r.readingDepth === "full_text").length;
  const quantCount = readings.filter(r => r.quantitative.effectSizes.length > 0 || r.quantitative.sampleSizes.length > 0).length;
  // S20/B: full depth breakdown persisted for groundedness trend tracking
  const depthBreakdown = {
    full_text: fullTextCount,
    abstract: readings.filter(r => r.readingDepth === "abstract").length,
    rule_based: readings.filter(r => r.readingDepth === "rule_based").length,
  };
  const readerLlmCost = (readings as any[]).reduce((s, r) => s + (typeof r?.costUsd === 'number' ? r.costUsd : 0), 0);
  stats.reader = { count: readings.length, fullText: fullTextCount, withQuantData: quantCount, depth: depthBreakdown, costUsd: readerLlmCost };

  // Surface per-source extraction failures (timeout/LLM abort/unparseable)
  // as a degraded step — rule_based fallbacks were previously invisible
  // here even when most of the corpus failed to extract.
  const extractionErrors = (readings as any[]).filter(r => r.extractionError);
  if (extractionErrors.length > 0) {
    const sample = extractionErrors.slice(0, 3).map(r => `${r.sourceId}: ${String(r.extractionError).slice(0, 80)}`).join(' | ');
    stats.reader.extractionFailures = extractionErrors.length;
    recordDegradedStep(stats, 'READER_EXTRACTION',
      new Error(`${extractionErrors.length}/${readings.length} sources fell back to rule_based — ${sample}`));
  }

  // MINICHECK SHADOW (optional): cheap claim↔document verdicts recorded for
  // calibration against the LLM fact-checker. Never gates — the point is to
  // measure whether a 400×-cheaper model agrees before trusting it upstream.
  if (!deps.frozenQuant && process.env.NOMOSX_MINICHECK === '1') {
    try {
      const { minicheckCheck } = await import('../../quant/minicheck-client');
      const { bestPassage } = await import('../devils-advocate');
      const srcById = new Map((topSources as any[]).map((s: any) => [s.id, s]));
      const pairs: Array<{ claim: string; document: string }> = [];
      for (const r of readings as any[]) {
        if (pairs.length >= 20) break;
        const doc = String(r.extractedText || srcById.get(r.sourceId)?.abstract || '').slice(0, 12000);
        if (doc.length < 200) continue;
        for (const c of (r.claims ?? []).slice(0, 2)) {
          if (pairs.length >= 20) break;
          const claim = String(c).trim();
          // Passage extraction, not the full document — measured cost on
          // CPU is linear in doc length (7s/pair at 500 chars, 44s at
          // 3000): the v13 single 20-pair x 12000-char call needed ~15
          // minutes against a 120s timeout, which is why the shadow never
          // measured anything. 700-char passages batch 6-per-call inside
          // the timeout (see citation-grounding for the same arithmetic).
          if (claim.length >= 20) pairs.push({ claim: claim.slice(0, 1000), document: bestPassage(doc, claim, 700) });
        }
      }
      const MC_BATCH = 4;
      const allResults: Array<{ label: 'supported' | 'not_supported' | 'unclear'; score: number; raw?: string }> = [];
      let durationMs = 0;
      for (let i = 0; i < pairs.length; i += MC_BATCH) {
        const batch = await minicheckCheck(pairs.slice(i, i + MC_BATCH));
        if (batch) { allResults.push(...batch.results); durationMs += batch.durationMs; }
      }
      const mc = allResults.length > 0 ? { results: allResults, checked: allResults.length, durationMs } : null;
      if (mc) {
        const tally = { supported: 0, not_supported: 0, unclear: 0 };
        for (const v of mc.results) tally[v.label] = (tally[v.label] ?? 0) + 1;
        stats.minicheckShadow = {
          checked: mc.checked,
          ...tally,
          durationMs: mc.durationMs,
          // Store a bounded sample for later agreement analysis vs factChecker.
          samples: mc.results.slice(0, 10).map((v, i) => ({
            claim: pairs[i]?.claim.slice(0, 160),
            label: v.label,
            raw: v.raw,
          })),
        };
        console.log(`${label} MINICHECK shadow: ${mc.checked} pairs — ${tally.supported} supported / ${tally.not_supported} not / ${tally.unclear} unclear (${mc.durationMs}ms)`);
      }
    } catch (err) {
      console.warn(`${label} MINICHECK shadow failed (non-blocking):`, err);
      recordDegradedStep(stats, 'MINICHECK_SHADOW', err);
    }
  }
  ctx.setReaderExtracts(readings);
  ctx.recordAgentTiming('READER', Date.now() - pipelineStart);

  // CONTEXT COMPRESSION removed (Lot 3): the compressed output was logged
  // and stored in stats but never consumed downstream — a pure LLM spend.
  // Downstream agents read the full readings via slimReadings/evidence bank.

  // ── EVIDENCE BANK (WebWeaver/Perplexity pattern) ──
  // Citations attach to extracted evidence AT READING TIME, not generation
  // time. The analyst is constrained to banked claims; post-render we flag
  // citations to sources that contributed no evidence (hallucination risk).
  let evidenceBankBlock: string | undefined;
  let evidenceBankRef: EvidenceBank | null = null;
  try {
    const { buildEvidenceBank, buildEvidenceBankBlock } = await import('../evidence-bank');
    evidenceBankRef = buildEvidenceBank(readings, topSources);
    if (evidenceBankRef.entries.length >= 8) {
      evidenceBankBlock = buildEvidenceBankBlock(evidenceBankRef);
      console.log(`${label} EVIDENCE BANK: ${evidenceBankRef.entries.length} entries across ${evidenceBankRef.perSource.size} sources`);
    }
    stats.evidenceBank = { entries: evidenceBankRef.entries.length, sourcesWithEvidence: evidenceBankRef.perSource.size };
  } catch (err) {
    console.warn(`${label} EVIDENCE BANK: build failed (non-blocking):`, err);
    recordDegradedStep(stats, 'EVIDENCE_BANK', err);
  }

  // Attach extractedText from READER V3 to topSources for claim grounding
  const readingByText = new Map(readings.map(r => [r.sourceId, r]));
  for (const src of topSources) {
    const r = readingByText.get((src as any).id);
    if (r?.extractedText) {
      (src as any).fullText = r.extractedText;
    }
    // Propagate reading depth so the rendered source list can disclose
    // abstract-only vs full-text evidence (think-tank form lever 4).
    if (r?.readingDepth) {
      (src as any).readingDepth = r.readingDepth;
    }
  }

  orchState.sourcesWithAbstract = readings.filter(r =>
    r.claims.length > 0 || r.methods.length > 0 || r.results.length > 0 ||
    (r.extractedText && r.extractedText.length > 100) ||
    r.readingDepth === "abstract" || r.readingDepth === "full_text"
  ).length;
  orchState.sourcesWithFullText = fullTextCount;
  const readerDecision = assessAfterReader(orchState);
  recordDecision(orchState, readerDecision);
  stats.orchestrator = stats.orchestrator || { decisions: [] };
  stats.orchestrator.decisions.push(readerDecision);

  // ── SELF-CORRECTION: READER — assess quality, retry if low (Reflexion pattern) ──
  try {
    const readerSCInput = readings.map((r: any) => ({
      sourceId: r.sourceId,
      claims: r.claims || [],
      confidence: r.confidence || 'medium',
    }));
    const scResult = await selfCorrectReader({
      query,
      readings: readerSCInput,
      maxRetries: 1,
      retryFn: async (feedback: string) => {
        // Re-run reader with feedback injected via memoryBlock (durable: this
        // is a full corpus re-read — checkpoint it like the primary pass)
        const { readerAgentV3 } = await import('../reader-agent-v3');
        const reRead = await durable('reader:selfcorrect', () =>
          readerAgentV3(topSources, {
            memoryBlock: feedback,
            domain: detectedDomain,
            maxConcurrency: isFreeRun() ? 2 : 4,
            timeout: isFreeRun() ? 300000 : isStrategic ? 180000 : undefined,
          }));
        return reRead.map((r: any) => ({
          sourceId: r.sourceId,
          claims: r.claims || [],
          confidence: r.confidence || 'medium',
        }));
      },
    });
    if (scResult.stats.triggered) {
      stats.selfCorrection = stats.selfCorrection || {};
      (stats.selfCorrection as any).reader = scResult.stats;
      addCost(scResult.stats.costUsd, 'SELF-CORRECTION (READER)');
      if (scResult.stats.improved) {
        // Replace readings with improved version
        const improvedReadings = scResult.readings;
        // Map back to full reading objects by sourceId
        for (const imp of improvedReadings) {
          const idx = readings.findIndex((r: any) => r.sourceId === imp.sourceId);
          if (idx >= 0 && imp.claims.length > readings[idx].claims.length) {
            readings[idx].claims = imp.claims;
          }
        }
        console.log(`${label} SELF-CORRECTION (READER): ${scResult.stats.originalScore} → ${scResult.stats.finalScore} after ${scResult.stats.retries} retry`);
      }
      // Log to AgentAuditLog for dashboard visibility
      prisma.agentAuditLog.create({
        data: {
          agent: 'reader',
          action: 'SELF_CORRECTION',
          metadata: JSON.stringify({
            phase: 'reader',
            originalScore: scResult.stats.originalScore,
            finalScore: scResult.stats.finalScore,
            retries: scResult.stats.retries,
            improved: scResult.stats.improved,
            issues: scResult.stats.issues.slice(0, 3),
          }),
        },
      }).catch(() => {}); // non-blocking
    }
  } catch (err) {
    console.warn(`${label} SELF-CORRECTION (READER): failed (non-blocking):`, err);
    recordDegradedStep(stats, 'SELF_CORRECTION_READER', err);
  }

  // ── ORCHESTRATOR ACTION: DEEPEN — was logged but never acted upon. NOW ACTED. ──
  if (readerDecision.action === "DEEPEN" && orchState.iteration < orchState.maxIterations) {
    console.log(`${label} ORCHESTRATOR: DEEPEN — ${readerDecision.reason}`);
    emitProgress(pipelineRunId, "READER", "started", `Deepening: extracting full-text for low-abstract sources...`);
    try {
      const sourcesNeedingFullText = topSources.filter((s: any) =>
        !s.abstract || s.abstract.length < 100
      ).slice(0, 8);
      let deepenedCount = 0;
      for (const source of sourcesNeedingFullText) {
        try {
          // Try to fetch full-text via available providers
          if ((source as any).doi || (source as any).url) {
            const { extractPDFText } = await import('../../providers/pdf-extractor');
            const pdfUrl = (source as any).url || ((source as any).doi ? `https://doi.org/${(source as any).doi}` : null);
            if (pdfUrl) {
              const result = await extractPDFText(pdfUrl, { maxPages: 20, timeout: 30000 });
              if (result.success && result.text && result.text.length > 500) {
                (source as any).fullText = result.text;
                (source as any).abstract = (source as any).abstract || result.text.slice(0, 500);
                deepenedCount++;
              }
            }
          }
        } catch (e) {
          // Non-blocking: continue with other sources
        }
      }
      if (deepenedCount > 0) {
        console.log(`${label} DEEPEN: extracted full-text for ${deepenedCount}/${sourcesNeedingFullText.length} sources`);
        // Re-run reader on deepened sources (durable: full re-read)
        const { readerAgentV3 } = await import('../reader-agent-v3');
        const deepenedReadings = await durable('reader:deepen', () =>
          readerAgentV3(topSources, {
            maxConcurrency: isFreeRun() ? 2 : 4,
            timeout: isFreeRun() ? 300000 : isStrategic ? 180000 : undefined,
          }));
        // Merge: keep the better reading per source
        for (const dr of deepenedReadings) {
          const idx = readings.findIndex((r: any) => r.sourceId === dr.sourceId);
          if (idx < 0 || (dr.claims?.length > (readings[idx]?.claims?.length || 0))) {
            if (idx >= 0) readings[idx] = dr;
          }
        }
        orchState.sourcesWithFullText = readings.filter((r: any) => r.readingDepth === "full_text").length;
        stats.orchestrator.deepenTriggered = true;
        stats.orchestrator.deepenedCount = deepenedCount;
      }
      orchState.iteration++;
      emitProgress(pipelineRunId, "READER", "completed", `Deepened ${deepenedCount} sources`);
    } catch (err) {
      console.warn(`${label} DEEPEN: failed (non-blocking):`, err);
      recordDegradedStep(stats, 'DEEPEN', err);
    }
  }

  // ── STEP 5b-2: HYPOTHESIS JUDGE — verdict per pre-registered hypothesis ──
  let hypothesisVerdictBlock = '';
  {
    try {
      const { hypothesisJudge, postReadFactors } = await import('../hypothesis-engine');
      // Post-read factors (étape 3): blind pre-registered hypotheses never
      // bind (audit: 118/135 inconclusive). Derive evidence-linked factors
      // from the landed readings and register them alongside — same judge,
      // same binding contract, origin 'post_read' when a factor wins.
      let judgedHypotheses = framing.hypotheses;
      if (process.env.NOMOSX_POST_READ_FACTORS !== '0') {
        try {
          const derived = await postReadFactors({
            query,
            forecastQuestion: (stats as any).forecastQuestion,
            sources: topSources,
            readings,
          });
          addCost(derived.costUsd, 'POST-READ FACTORS');
          if (derived.factors.length > 0) {
            judgedHypotheses = [...framing.hypotheses, ...derived.factors];
            (stats as any).postReadFactors = derived.factors.length;
            console.log(`${label} POST-READ FACTORS: ${derived.factors.length} factors registered alongside ${framing.hypotheses.length} blind hypotheses`);
          }
        } catch (fErr) {
          console.warn(`${label} POST-READ FACTORS failed (non-blocking):`, fErr);
        }
      }
      // Bounded fast retry: a judge that THROWS or returns neither a bound
      // thesis nor an explicit absence verdict is transient infrastructure
      // noise — one immediate re-run beats a 20h HELD-retry wait (audit:
      // thesis_evaluation_unavailable was the weakest recovery point).
      // thesisAbsent IS a verdict — never retried.
      let judge: Awaited<ReturnType<typeof hypothesisJudge>> | null = null;
      let lastJudgeErr: unknown = null;
      for (let attempt = 0; attempt < 2 && !judge; attempt++) {
        try {
          const j = await hypothesisJudge(judgedHypotheses, topSources, readings, quant.evidenceBlock || undefined, query, (stats as any).forecastQuestion);
          addCost(j.costUsd, 'HYPOTHESIS JUDGE');
          if (j.boundThesis || j.thesisAbsent) {
            judge = j;
          } else {
            lastJudgeErr = new Error('hypothesis judge returned no verdict (inconclusive)');
            if (attempt === 0) console.warn(`${label} HYPOTHESIS JUDGE: inconclusive — retrying once`);
          }
        } catch (jErr) {
          lastJudgeErr = jErr;
          if (attempt === 0) console.warn(`${label} HYPOTHESIS JUDGE: attempt failed — retrying once:`, jErr);
        }
      }
      if (!judge) throw lastJudgeErr ?? new Error('hypothesis judge unavailable');
      hypothesisVerdictBlock = judge.verdictBlock;
      stats.hypothesisJudge = {
        verdicts: judge.verdicts.map(v => ({ id: v.id, verdict: v.verdict, confidence: v.confidence })),
        costUsd: judge.costUsd,
      };
      // Source-first thesis contract: the central claim is chosen FROM the
      // corpus (best-supported hypothesis), not asserted before evidence.
      // Downstream (post-analyst) verifies the written verdict stays inside it.
      if (judge.boundThesis) {
        stats.thesisBinding = {
          id: judge.boundThesis.id,
          statement: judge.boundThesis.statement,
          verdict: judge.boundThesis.verdict,
          confidence: judge.boundThesis.confidence,
          supportingSources: judge.boundThesis.supportingSourceCount ?? 0,
          supportingEvidence: judge.boundThesis.supportingEvidence,
          contraryEvidence: judge.boundThesis.contraryEvidence,
          origin: judge.thesisOrigin ?? 'registered',
        };
      } else if (judge.thesisAbsent) {
        // Corpus supports NO defensible claim — registered verdicts and
        // bottom-up derivation both came back empty. Pipeline refuses before
        // the analyst tail: a corpus that yields no thesis can only produce
        // a HELD artifact at full price.
        stats.thesisBinding = { absent: 'no_supportable_thesis' };
      } else {
        stats.thesisBinding = { unavailable: true };
      }
    } catch (err) {
      // Cancelled scope must propagate — a dead run degrading to "unbound
      // analyst" is a silent-failure class, not a recoverable judge error.
      const { assertExecutionActive } = await import('../../worker/execution-scope');
      assertExecutionActive();
      stats.thesisBinding = { unavailable: true };
      console.warn(`${label} HYPOTHESIS JUDGE: failed (non-blocking):`, err);
      recordDegradedStep(stats, 'HYPOTHESIS_JUDGE', err);
    }
  }

  // DPP SYNTHESIS (V3.1)
  let dppContextBlock: string | null = null;
  if (stats.thesisBinding?.absent || stats.thesisBinding?.unavailable) {
    return {
      readings, framing, quant, quantBridge, readerMemoryBlock,
      evidenceBankBlock, evidenceBankRef, hypothesisVerdictBlock,
      dppContextBlock, roundTableBlock: null,
    };
  }
  try {
    if (readings.length > 8) {
      const { extractAtomicKeyPoints, selectDiverseKeyPoints, formatKeyPointsForAnalyst } = await import("../dpp-synthesis");
      const keyPoints = await extractAtomicKeyPoints(readings.map((r: any, i: number) => ({ sourceId: r.sourceId, sourceIndex: i, claims: r.claims || [], methods: r.methods || [], results: r.results || [], limitations: r.limitations || [], title: topSources[i]?.title, abstract: topSources[i]?.abstract || undefined })));
      const selection = selectDiverseKeyPoints(keyPoints, 20, 0.5);
      dppContextBlock = formatKeyPointsForAnalyst(selection);
      if (dppContextBlock) { console.log(`${label} DPP SYNTHESIS: ${selection.selectedPoints.length}/${keyPoints.length} points (diversity=${Math.round(selection.diversityScore * 100)}%)`); stats.dppSynthesis = { totalPoints: keyPoints.length, selectedPoints: selection.selectedPoints.length, diversityScore: selection.diversityScore, coverageScore: selection.coverageScore } as any; }
    }
  } catch (err) { console.warn(`${label} DPP SYNTHESIS: failed (non-blocking):`, err); recordDegradedStep(stats, 'DPP_SYNTHESIS', err); }

  // ADAPTIVE RAG (V3.1)
  try {
    const { assessRetrievalSufficiency } = await import("../adaptive-rag");
    const assessment = await assessRetrievalSufficiency({ researchQuestion: query, sources: topSources.map((s: any) => ({ title: s.title, abstract: s.abstract || "", provider: s.provider, year: s.year })), readings: readings.map((r: any) => ({ sourceId: r.sourceId, claims: r.claims, confidence: r.confidence })) });
    stats.adaptiveRag = { sufficient: assessment.sufficient, confidence: assessment.confidence, gaps: assessment.gaps } as any;
    if (!assessment.sufficient) console.log(`${label} ADAPTIVE RAG: insufficient (${assessment.confidence}%): ${assessment.gaps.join("; ")}`);
    else console.log(`${label} ADAPTIVE RAG: sufficient (${assessment.confidence}%)`);
  } catch (err) { console.warn(`${label} ADAPTIVE RAG: failed (non-blocking):`, err); recordDegradedStep(stats, 'ADAPTIVE_RAG', err); }

  // ROUND-TABLE DELIBERATION (V3.1) for controversial topics
  let roundTableBlock: string | null = null;
  if (isStrategic && runDeliberationStep) {
    try {
      const isControversial = ((primedContext?.activeControversies?.length ?? 0) > 0) || (readings.some((r: any) => r.claimClassifications?.some((c: any) => c.type === "controversial")));
      if (isControversial) {
        const { deliberate } = await import("../round-table");
        const dr = await deliberate(query, topSources.slice(0, 5).map((s: any) => ({ title: s.title, abstract: s.abstract || "" })), { rounds: 2, participants: 3 });
        stats.roundTable = { consensus: dr.consensus, participants: dr.participants.length, rounds: dr.rounds.length } as any;
        console.log(`${label} ROUND-TABLE: consensus=${dr.consensus}, ${dr.participants.length}p, ${dr.rounds.length}r`);
        if (dr.synthesis) roundTableBlock = `## ROUND-TABLE DELIBERATION\nConsensus: ${dr.consensus.toUpperCase()}\n\n${dr.synthesis}`;
      }
    } catch (err) { console.warn(`${label} ROUND-TABLE: failed (non-blocking):`, err); recordDegradedStep(stats, 'ROUND_TABLE', err); }
  }

  return {
    readings, framing, quant, quantBridge, readerMemoryBlock,
    evidenceBankBlock, evidenceBankRef, hypothesisVerdictBlock,
    dppContextBlock, roundTableBlock,
  };
}
