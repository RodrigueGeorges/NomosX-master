/**
 * STYLE GATES → COPY EDITOR → SIGNAL SWEEP → DA RE-CHECK.
 * Extracted from pipeline-v2.ts — identical semantics, one cohesive unit.
 *
 * Coupling rationale (why these three stay together): style gates post
 * `style_violation` signals consumed by the sweep; the sweep's revision editor
 * mutates html; the DA re-check re-judges the corrected artifact. Splitting
 * them would re-introduce the stale-evaluator class the S28 versioning fixed.
 */

import type { TailStepContext } from './types';
import type { AgentSignal } from '../signals';
import { recordDegradedStep } from '../degraded-steps';
import { hasRunHeadroom, remainingRunMs } from './time-budget';

/** Wall-clock guards for the post-render tail. Observed live (CBAM run):
 *  copy editor + signal sweep + TWO DA rechecks + hero image stacked ~25min
 *  of LLM work AFTER the artifact was final — the run hit the deadline
 *  mid-tail and persisted nothing. Non-critical polish yields to the
 *  persistence tail: better an unpolished artifact judged by the gate than
 *  a polished one that never reaches it. */
const COPY_EDITOR_HEADROOM_MS = 3 * 60 * 1000;
const SIGNAL_SWEEP_HEADROOM_MS = 6 * 60 * 1000;
const DA_RECHECK_HEADROOM_MS = 9 * 60 * 1000;

export async function runStyleSweepRecheck(ctx: TailStepContext): Promise<void> {
  const { stats, topSources, query, label } = ctx;
  const pipelineCtx = ctx.pipelineCtx;
  const isBudgetConstrained = ctx.isRepairBudgetConstrained ?? ctx.isBudgetConstrained ?? (() => false);
  const addCost = ctx.addCost ?? (() => {});

  // LOT 5.1/5.7: Style gates + numerical gate on final HTML
  try {
    const { runStyleGates, runNumericalGate } = await import('../style-gates');
    const styleResult = runStyleGates(ctx.html);
    const numResult = runNumericalGate(ctx.html, topSources.length);
    stats.styleGates = {
      violations: styleResult.violations.length,
      passed: styleResult.passed,
      gateDetails: styleResult.violations.slice(0, 10).map(v => ({ gate: v.gate, match: v.match, suggestion: v.suggestion })),
    };
    stats.numericalGate = {
      violations: numResult.violations.length,
      passed: numResult.passed,
      details: numResult.violations.slice(0, 10).map(v => ({ match: v.match, suggestion: v.suggestion })),
    };
    if (styleResult.violations.length > 0) {
      console.log(`${label} STYLE GATES: ${styleResult.violations.length} violations (G1-G10)`);
      // Emit as signals — resolvable at sweep checkpoints, not just inline.
      for (const v of styleResult.violations.slice(0, 10)) {
        pipelineCtx.postSignal('style_violation', `${v.gate}: "${v.match}" → ${v.suggestion}`, {
          postedBy: 'STYLE_GATES', intensity: 0.4, ttlMs: 20 * 60 * 1000,
          payload: { gate: v.gate, match: v.match, suggestion: v.suggestion },
        });
      }
    }

    // ── COPY EDITOR — the missing newsroom role: detection existed (style gates,
    // editorial panel reviewer) but nothing FIXED the prose. Surgical edit-list
    // contract: LLM returns {find, replace} pairs, applied only after verbatim +
    // citation-preservation verification (see copy-editor.ts). Triggers on style
    // violations OR a weak editorial panel score with concrete findings.
    const editorialFindings = ((stats.criticPanel as any)?.dimensions ?? [])
      .filter((d: any) => d.dimension === 'editorial' && d.score < 7)
      .flatMap((d: any) => (d.findings ?? []).slice(0, 3));
    if ((styleResult.violations.length > 0 || editorialFindings.length > 0) && !isBudgetConstrained()
      && hasRunHeadroom(ctx.pipelineStart, ctx.isStrategic, COPY_EDITOR_HEADROOM_MS)) {
      try {
        const { copyEditHtml } = await import('../copy-editor');
        const ce = await copyEditHtml(ctx.html, { violations: styleResult.violations, editorialFindings });
        addCost(ce.costUsd, 'COPY_EDITOR');
        if (ce.applied > 0) {
          ctx.html = ce.html;
          const after = runStyleGates(ctx.html);
          console.log(`${label} COPY EDITOR: ${ce.applied} edits applied (${ce.skipped} rejected) → violations ${styleResult.violations.length} → ${after.violations.length}`);
          stats.copyEditor = { applied: ce.applied, skipped: ce.skipped, violationsBefore: styleResult.violations.length, violationsAfter: after.violations.length, costUsd: ce.costUsd };
          stats.styleGates.violations = after.violations.length;
          stats.styleGates.passed = after.passed;
        } else {
          stats.copyEditor = { applied: 0, skipped: ce.skipped, costUsd: ce.costUsd };
        }
      } catch (ceErr) {
        console.warn(`${label} COPY EDITOR: failed (non-blocking):`, ceErr);
        recordDegradedStep(stats, 'COPY_EDITOR', ceErr);
      }
    }
    // Claude §1.5: the unsourced-number sanitizer used to run only inside
    // quality-loop/repair — AFTER the DA had already judged numbers it
    // would later see sanitized. Run the deterministic pass HERE, at the
    // last mutation point before the gate, then recount. Whatever remains
    // becomes a hard publication-gate failure (unsourced_numbers).
    let numViolations = numResult.violations.length;
    if (numViolations > 0) {
      try {
        const { sanitizeUnsourcedNumbers } = await import('../citation-repair');
        const san = sanitizeUnsourcedNumbers(ctx.html);
        if (san.sanitized > 0) {
          ctx.html = san.html;
          const recount = runNumericalGate(ctx.html, topSources.length);
          numViolations = recount.violations.length;
          stats.numericalGate = {
            violations: numViolations,
            passed: numViolations === 0,
            sanitized: san.sanitized,
            details: recount.violations.slice(0, 10).map(v => ({ match: v.match, suggestion: v.suggestion })),
          };
          console.log(`${label} NUMERICAL GATE: sanitized ${san.sanitized} unsourced numbers → ${numViolations} remaining`);
        }
      } catch (sanErr) {
        console.warn(`${label} NUMERICAL GATE sanitize failed (non-blocking):`, sanErr);
        recordDegradedStep(stats, 'NUMERICAL_SANITIZE', sanErr);
      }
    }
    if (numViolations > 0) {
      console.log(`${label} NUMERICAL GATE: ${numViolations} unsourced numbers remain after sanitize (first 5: ${(stats.numericalGate as any)?.details?.slice(0, 5).map((d: any) => d.match).join(', ') ?? ''})`);
      stats.numericalGate = { ...(stats.numericalGate as object), violations: numViolations, passed: false };
    }

    // ATOMIC-FACT GATE (directive 2026-12-21): sentence-level — any sentence
    // carrying a number/date/attribution/study-reference without a citation
    // is an unsourced empirical claim. No sanitizer exists (citations cannot
    // be invented deterministically): violations flow to the publication
    // gate as a hard check.
    try {
      const { runAtomicFactGate } = await import('../atomic-fact-gate');
      const af = runAtomicFactGate(ctx.html);
      stats.atomicFactGate = {
        violations: af.violations.length,
        passed: af.passed,
        details: af.violations.slice(0, 10).map(v => ({ match: v.match, triggers: v.pattern })),
      };
      if (!af.passed) {
        console.log(`${label} ATOMIC-FACT GATE: ${af.violations.length} uncited empirical sentence(s) — hard gate input (first 3: ${af.violations.slice(0, 3).map(v => v.match.slice(0, 60)).join(' | ')})`);
      }
    } catch (afErr) {
      console.warn(`${label} ATOMIC-FACT GATE failed (non-blocking):`, afErr);
      recordDegradedStep(stats, 'ATOMIC_FACT_GATE', afErr);
    }
  } catch (err) {
    console.warn(`${label} STYLE GATES: failed (non-blocking):`, err);
    recordDegradedStep(stats, 'STYLE_GATES', err);
  }

  // ── SIGNAL SWEEP (post-render): the collective deliberation checkpoint. ──
  // Signals posted during the run (DA objections → substance_weak, grounding
  // gaps → claim_unverifiable, style → style_violation) are drained in
  // mission-priority order to their resolvers. substance_weak is resolved by
  // the revision editor — surgical edits that address adversarial objections
  // in the final HTML BEFORE the gate ever sees them.
  try {
    if (!isBudgetConstrained() && hasRunHeadroom(ctx.pipelineStart, ctx.isStrategic, SIGNAL_SWEEP_HEADROOM_MS)) {
      pipelineCtx.signals.registerResolver('substance_weak', async (sigs: AgentSignal[]) => {
        const daStats = stats.devilsAdvocate as any;
        const { reviseForFindings } = await import('../revision-editor');
        const weakFindings = ((stats.criticPanel as any)?.dimensions ?? [])
          .filter((d: any) => d.mustFix || d.score <= 4)
          .flatMap((d: any) => (d.findings ?? []).slice(0, 3).map((f: string) => `[${d.dimension}] ${f}`));
        // Structural editor findings are narrative defects the revision editor
        // can fix in the HTML (governing thought missing, broken arc, logical
        // gap) — they were previously stored but never acted on.
        const se = stats.structuralEditor as any;
        if (typeof se?.overallStructure === 'number' && se.overallStructure < 75) {
          weakFindings.push(
            ...(se.topSectionIssues ?? []).slice(0, 3).map((i: string) => `[structure] ${i}`),
            ...(se.topSuggestions ?? []).slice(0, 2).map((s: string) => `[structure] ${s}`),
          );
        }
        const rev = await reviseForFindings(ctx.html, {
          gateReasons: [],
          daChallenges: sigs.map((s: AgentSignal) => ({ type: String(s.payload?.type ?? 'challenge'), text: s.content })),
          killShot: daStats?.killShot,
          weakFindings,
        });
        addCost(rev.costUsd, 'REVISION_EDITOR');
        if (rev.applied > 0) { ctx.html = rev.html; ctx.bumpHtmlArtifact(); return { resolved: true, note: `${rev.applied} edit(s) — ${rev.skipped} rejected` }; }
        return { resolved: false, note: `0 edits applied (${rev.skipped} rejected)` };
      }, { batch: true });

      const sweep = await pipelineCtx.signals.sweep({
        mission: pipelineCtx.mission,
        metrics: {
          trust: stats.criticalLoop?.finalScore ?? 0,
          groundedness: stats.claimGrounding?.groundedness ?? 100,
          citationCoverage: 0,
          sourceCount: topSources.length,
          qualityScore: 0,
          centralScenarioOk: true,
        },
        maxResolutions: 3,
      });
      if (sweep.resolved > 0 || sweep.failed > 0) {
        (stats as Record<string, unknown>).signalSweep = { resolved: sweep.resolved, failed: sweep.failed, remaining: sweep.remaining };
        console.log(`${label} SIGNAL SWEEP: ${sweep.resolved} resolved, ${sweep.failed} failed, ${sweep.remaining} open — ${sweep.results.map((r: { signal: AgentSignal; res: { resolved: boolean } }) => `${r.signal.type}=${r.res.resolved ? 'ok' : 'no'}`).join(', ')}`);
      }
    }
  } catch (sweepErr) {
    console.warn(`${label} SIGNAL SWEEP: failed (non-blocking):`, sweepErr);
    recordDegradedStep(stats, 'SIGNAL_SWEEP', sweepErr);
  }

  // ── DA RE-CHECK (post-sweep): if the devil's advocate failed the analysis
  // (veto, reject verdict, or a publishability score below the gate's 40
  // threshold), the verdict must be re-evaluated on the artifact the gate will
  // actually judge — the post-repair HTML. The first verdict was rendered on
  // the ANALYSIS; citation repair, grounding, copy edits and the substance
  // sweep all mutated the artifact since. Gating the re-check on the sweep
  // having resolved a substance_weak signal left veto scores 18-38 frozen on
  // artifacts the OTHER repairs had already corrected (quality capped ~62-68,
  // observed on every HELD run). One re-check (~$0.02), skipped when
  // budget-constrained. The fresh verdict replaces the stored one either way:
  // it describes the adopted artifact, which is what the gate must judge. ──
  try {
    const daStats = stats.devilsAdvocate as Record<string, unknown> | undefined;
    // Re-check also fires when the evaluator itself fell (error/incomplete/
    // skipped) — evaluation_availability hard-fails the gate on those, and
    // a transient provider outage is the classic recoverable case. The
    // budget guard below still bounds the spend.
    const daGateFailing = (stats as any).devilsAdvocateVeto === true
      || daStats?.verdict === 'reject'
      || (typeof daStats?.publishabilityScore === 'number' && daStats.publishabilityScore < 40)
      || daStats?.error !== undefined
      || daStats?.evaluationComplete === false
      || daStats?.skipped === true;
    if (daGateFailing && !isBudgetConstrained()
      && hasRunHeadroom(ctx.pipelineStart, ctx.isStrategic, DA_RECHECK_HEADROOM_MS)) {
      const { runDevilsAdvocate } = await import('../devils-advocate');
      const recheck = await runDevilsAdvocate(
        query,
        ctx.html,
        topSources.map((s: any) => ({ title: s.title, provider: s.provider, year: s.year, excerpt: String(s.fullText ?? s.abstract ?? '').slice(0, 3000) || undefined })),
        { mode: ctx.isStrategic ? 'strategic' : 'brief', domain: ctx.detectedDomain, debateContext: ctx.debateContext },
      );
      addCost(recheck.costUsd, 'DEVILS_ADVOCATE_RECHECK');
      const recheckFatal = recheck.fatalChallenges?.length ?? 0;
      const { daVetoStands } = await import('./da-veto');
      const vetoCheck = daVetoStands(
        { verdict: recheck.verdict, overallStrength: recheck.overallStrength, publishabilityScore: recheck.publishabilityScore, fatalChallenges: recheckFatal },
        { overallStrength: daStats?.overallStrength as number | undefined, fatalChallenges: daStats?.fatalChallenges as number | undefined, veto: (stats as any).devilsAdvocateVeto === true },
      );
      const stillVetoWorthy = vetoCheck.stands;
      console.log(`${label} DA RE-CHECK: strength ${daStats?.overallStrength ?? '?'}→${recheck.overallStrength}/100, fatal ${daStats?.fatalChallenges ?? '?'}→${recheckFatal} — veto ${stillVetoWorthy ? 'STANDS' : 'LIFTED'} (${vetoCheck.reason})`);
      (stats as any).devilsAdvocateRecheck = {
        verdict: recheck.verdict,
        overallStrength: recheck.overallStrength,
        publishabilityScore: recheck.publishabilityScore,
        fatalChallenges: recheckFatal,
        vetoLifted: !stillVetoWorthy && (stats as any).devilsAdvocateVeto === true,
        vetoReason: vetoCheck.reason,
        costUsd: recheck.costUsd,
      };
      (stats as any).devilsAdvocateVeto = stillVetoWorthy;
      // Fresh challenges on the corrected artifact feed the retry's retrieval
      // mission too — evidence-bound ones are not copy-editable.
      const { persistDaEvidenceQueries } = await import('./debate-advocate');
      persistDaEvidenceQueries(stats, [...(recheck.fatalChallenges || []), ...(recheck.majorChallenges || [])], label);
      stats.devilsAdvocate = ctx.tagEval({
        evaluationComplete: recheck.evaluationComplete,
        verdict: recheck.verdict,
        overallStrength: recheck.overallStrength,
        publishabilityScore: recheck.publishabilityScore,
        fatalChallenges: recheckFatal,
        majorChallenges: recheck.majorChallenges?.length ?? 0,
        killShot: recheck.killShot?.slice(0, 400) ?? '',
        topChallenges: [...(recheck.fatalChallenges || []), ...(recheck.majorChallenges || [])]
          .slice(0, 3)
          .map((c: any) => ({ type: c.challengeType || c.type || 'challenge', text: String(c.challenge || c.text || '').slice(0, 300) })),
        vulnerabilityTexts: (recheck.futureVulnerabilities || []).slice(0, 3).map((v: any) => String(v).slice(0, 200)),
        futureVulnerabilities: recheck.futureVulnerabilities?.length || 0,
        costUsd: recheck.costUsd,
      }, 'html');
    }
  } catch (recheckErr) {
    console.warn(`${label} DA RE-CHECK failed (non-blocking):`, recheckErr);
    recordDegradedStep(stats, 'DA_RECHECK', recheckErr);
  }
}
