/**
 * REVISION CONTROLLER — NomosX
 *
 * The collective-intelligence loop the pipeline was missing: when the
 * publication gate returns `revise` or `hold`, its failures are posted as
 * typed signals onto a SignalBus, and registered resolvers resolve them —
 * ordered by the bus's goal-directed priority (signals serving unmet mission
 * targets first), not by a hardcoded ladder.
 *
 * Resolvers (registered here, but the pattern is open — any new signal type
 * works if a resolver exists):
 *   scenario_invalid  — deterministic re-render from the persisted decision
 *   citation_gap      — deterministic citation backfill
 *   substance_weak    — revision-editor surgical edits (DA objections, kill
 *                       shot, weak panel findings) — batch, one LLM call
 *   style_violation   — copy editor — batch, one LLM call
 *
 * Integrity guards after the sweep: citation count must not regress, the
 * central-scenario block must still parse complete, and total length must not
 * collapse. Any regression reverts ALL repairs — the gate is never weakened,
 * only the artifact is fixed.
 */

import { createHash } from 'node:crypto';
import { parseEditorialInquiry } from '../brand/inquiry-html-parse';
import { renderCentralScenarioBlock, type CentralScenarioLabels } from './position-first-renderer';
import { repairCitations } from './citation-repair';
import { runStyleGates } from './style-gates';
import { copyEditHtml } from './copy-editor';
import { reviseForFindings } from './revision-editor';
import { SignalBus, type AgentSignal, type Mission } from './signals';
import { detectNovlangue } from './novlangue-detector';
import type { PublicationGateResult } from './publication-gate';
import type { CentralScenarioDecision } from './editorial-types';
import { countEditorialWordsHtml } from './inquiry-funnel-utils';

export interface RevisionInput {
  html: string;
  gate: PublicationGateResult;
  centralScenario?: CentralScenarioDecision;
  requireCentralScenario?: boolean;
  sourceCount: number;
  analysis?: Record<string, unknown>;
  sources?: { title: string; authors?: { author?: { name?: string } }[]; provider?: string }[];
  /** Trust decomposition — which components dragged the composite down.
   *  Lets the router post the signal matching the WEAK component instead of
   *  a blind generic retry. */
  trustComponents?: {
    citationCoverage?: number; groundedness?: number; factIntegrity?: number;
    nliIntegrity?: number; sourceCheckIntegrity?: number; diversity?: number;
    criticScore?: number | null;
  };
  devilsAdvocate?: {
    publishabilityScore?: number;
    fatalChallenges?: number;
    topChallenges?: { type: string; text: string }[];
    killShot?: string;
  };
  criticPanel?: { dimensions?: { dimension: string; score: number; findings: string[]; mustFix: boolean }[] };
  budgetConstrained?: boolean;
  // Plan §4.5 — per-corrector success telemetry: callers pass a stats-backed
  // array; every resolver outcome lands here for the frozen-set report.
  correctorOutcomes?: { corrector: string; resolved: boolean; note: string }[];
}

export interface RevisionResult {
  html: string;
  changed: boolean;
  actions: string[];
  costUsd: number;
}

const CENTRAL_BLOCK_RE = /<section\b[^>]*class="[^"]*\bcentral-scenario\b[^"]*"[^>]*>[\s\S]*?<\/section>/i;

function citationCount(html: string): number {
  return (html.match(/href="#ref-\d+"/g) ?? []).length + (html.match(/\[(?:SRC|E)-\d+\]/g) ?? []).length;
}

/** Distinct evidence anchors — compression may deduplicate repeated citation
 *  instances while still representing every cited source. */
function citationSourceCount(html: string): number {
  const ids = new Set<string>();
  for (const match of html.matchAll(/href="#ref-(\d+)"/g)) ids.add(`ref-${match[1]}`);
  for (const match of html.matchAll(/\[(SRC|E)-(\d+)\]/g)) ids.add(`${match[1]}-${match[2]}`);
  return ids.size;
}

function wordCount(html: string): number {
  return countEditorialWordsHtml(html);
}

/** Detect French output — same heuristic as citation-repair's language check. */
function isFrenchHtml(html: string): boolean {
  const text = html.replace(/<[^>]+>/g, ' ').slice(0, 20000);
  const words = text.match(/\b(le|la|les|des|une|dans|pour|avec|nous|notre|que|qui|est|sont|cette|ces|aux|par|sur|entre|selon)\b/gi) ?? [];
  const total = text.split(/\s+/).filter(Boolean).length;
  return total > 0 && words.length / total > 0.06;
}

/**
 * Recover the section's existing labels so a repaired block keeps the
 * publication's locale and style voice (the parser is label-agnostic, the
 * reader is not).
 */
function extractExistingLabels(block: string): Partial<CentralScenarioLabels> {
  const strip = (s: string) => s.replace(/<[^>]+>/g, '').trim();
  const eyebrow = block.match(/<p class="nx-eyebrow"[^>]*>([\s\S]*?)<\/p>/i)?.[1];
  const horizonPrefix = block.match(/<p>([\s\S]*?)<span class="central-horizon"/i)?.[1];
  const confPrefix = block.match(/<p>([\s\S]*?)<span class="central-confidence"/i)?.[1];
  const h4s = [...block.matchAll(/<h4[^>]*>([\s\S]*?)<\/h4>/gi)].map(m => strip(m[1]));
  const labels: Partial<CentralScenarioLabels> = {};
  if (eyebrow) labels.title = strip(eyebrow);
  if (horizonPrefix) labels.horizon = strip(horizonPrefix).replace(/:\s*$/, '');
  if (confPrefix) labels.confidence = strip(confPrefix).replace(/:\s*$/, '');
  if (h4s[0]) labels.why = h4s[0];
  if (h4s[1]) labels.implications = h4s[1];
  if (h4s[2]) labels.revision = h4s[2];
  return labels;
}

/** Rebuild the central-scenario block verbatim from the persisted decision. */
function repairCentralScenarioImpl(
  html: string,
  central: CentralScenarioDecision,
  sourceCount: number,
): { html: string; changed: boolean } {
  const existing = html.match(CENTRAL_BLOCK_RE)?.[0];
  const extracted = existing ? extractExistingLabels(existing) : {};
  const french = isFrenchHtml(html);
  const labels: CentralScenarioLabels | undefined =
    extracted.title && extracted.why && extracted.implications && extracted.revision
      ? {
          title: extracted.title,
          why: extracted.why,
          implications: extracted.implications,
          revision: extracted.revision,
          horizon: extracted.horizon ?? 'Horizon',
          confidence: extracted.confidence ?? (french ? 'Confiance éditoriale' : 'Editorial confidence'),
        }
      : undefined;
  const block = renderCentralScenarioBlock(central, { sourceCount, french, labels });

  let next: string;
  if (existing) {
    next = html.replace(CENTRAL_BLOCK_RE, () => block);
  } else {
    // No block at all — insert before the verdict section, else before </article>, else append.
    const verdictIdx = html.search(/<section\b[^>]*class="[^"]*\bverdict\b/i);
    const articleEnd = html.search(/<\/article>/i);
    if (verdictIdx >= 0) next = html.slice(0, verdictIdx) + block + '\n' + html.slice(verdictIdx);
    else if (articleEnd >= 0) next = html.slice(0, articleEnd) + block + '\n' + html.slice(articleEnd);
    else next = html + '\n' + block;
  }

  // Guard: the repaired block must re-parse complete AND match the decision
  // on EVERY field the gate compares — the previous name+rationale-only guard
  // could report a successful repair while the gate still hard-failed on
  // description/horizon/implications/triggers drift.
  const rendered = parseEditorialInquiry(next)?.centralScenario;
  // Same normalization contract as the publication gate's central_scenario
  // check (publication-gate.ts): HTML entities must decode before comparing —
  // the re-rendered block escapes apostrophes/quotes (&amp;#039; etc.) while
  // the persisted decision keeps raw characters. Without this the guard
  // rejects every repair on entity-bearing text and the gate hard-fails.
  const normalize = (t: string) => t
    .replace(/&(?:#0?39|apos);/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\[(?:SRC-?|E-?)\d+\]/g, '')
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const ok = !!rendered?.name && !!rendered.description && !!rendered.rationale
    && !!rendered.horizon && !!rendered.confidence
    && rendered.implications.length > 0 && rendered.revisionTriggers.length > 0
    && normalize(rendered.name) === normalize(central.name)
    && normalize(rendered.description) === normalize(central.description)
    && normalize(rendered.rationale) === normalize(central.rationale)
    && normalize(rendered.horizon) === normalize(central.horizon)
    && normalize(rendered.implications.join(' ')) === normalize(central.implications.join(' '))
    && normalize(rendered.revisionTriggers.join(' ')) === normalize(central.revisionTriggers.join(' '));
  return ok ? { html: next, changed: next !== html } : { html, changed: false };
}

/**
 * Deterministic last-mile re-assertion of the central-scenario block.
 * Downstream editors (revision editor, copy editor, pack injection) can
 * paraphrase inside the block after render — the gate then hard-fails
 * central_scenario on render-vs-decision drift. Call once on the final
 * artifact, after every mutation, before persistence/gate.
 */
export function ensureCentralScenarioBlock(
  html: string,
  central: CentralScenarioDecision,
  sourceCount: number,
): { html: string; changed: boolean } {
  return repairCentralScenarioImpl(html, central, sourceCount);
}

interface RevisionCtx {
  html: string;
  input: RevisionInput;
  actions: string[];
  costUsd: number;
}

export async function reviseForGate(input: RevisionInput): Promise<RevisionResult> {
  const ctx: RevisionCtx = { html: input.html, input, actions: [], costUsd: 0 };
  const originalCitations = citationCount(ctx.html);
  const originalCitationSources = citationSourceCount(ctx.html);
  const originalWords = wordCount(ctx.html);
  const failed = new Set(input.gate.checks.filter(c => !c.passed).map(c => c.checkType));

  const bus = new SignalBus<RevisionCtx>(ctx);

  // ── Post gate failures as signals ──
  if (failed.has('central_scenario') && input.centralScenario) {
    bus.post('scenario_invalid', 'Central scenario block missing, incomplete, or diverged from persisted decision', {
      postedBy: 'GATE', intensity: 1.0, ttlMs: 30 * 60 * 1000,
    });
  }
  if (failed.has('citation_coverage') || failed.has('claim_citation_density')) {
    bus.post('citation_gap', 'Citation coverage below gate threshold', {
      postedBy: 'GATE', intensity: 0.8, ttlMs: 30 * 60 * 1000,
    });
  }

  // trust_score failure decomposes — the composite tells us WHICH component
  // is weak, and each weak component has a specialist resolver. The gate is
  // a router, not a verdict.
  if (failed.has('trust_score') && input.trustComponents) {
    const tc = input.trustComponents;
    if ((tc.citationCoverage ?? 1) < 0.6) {
      bus.post('citation_gap', `Trust decomposition: citation coverage ${Math.round((tc.citationCoverage ?? 0) * 100)}% is the weak component`, {
        postedBy: 'TRUST_ROUTER', intensity: 0.8, ttlMs: 30 * 60 * 1000,
      });
    }
    if ((tc.criticScore ?? 100) < 40 || (tc.groundedness ?? 1) < 0.65) {
      bus.post('substance_weak', `Trust decomposition: ${(tc.criticScore ?? 100) < 40 ? `critic ${tc.criticScore}/100` : `groundedness ${Math.round((tc.groundedness ?? 0) * 100)}%`} is the weak component — strengthen or adjudicate`, {
        postedBy: 'TRUST_ROUTER', intensity: 0.85, ttlMs: 30 * 60 * 1000,
        payload: {
          gateReasons: input.gate.reasons,
          weakFindings: [`Composite trust below bar: weakest components are ${[
            (tc.criticScore ?? 100) < 40 ? `critic(${tc.criticScore})` : null,
            (tc.groundedness ?? 1) < 0.65 ? `groundedness(${Math.round((tc.groundedness ?? 0) * 100)}%)` : null,
          ].filter(Boolean).join(', ')} — repair or explicitly adjudicate the contested points`],
        },
      });
    }
  }

  // length_excess — the soft length_density check (cap scales with cited
  // claims) routes to the compressor. A failed compression never holds.
  const lengthFailed = input.gate.checks.find(c => c.checkType === 'length_density' && !c.passed);
  if (lengthFailed) {
    bus.post('length_excess', 'Piece is diluted for its evidence (words per cited claim above cap) — compress without touching thesis, numbers or citations', {
      postedBy: 'GATE', intensity: 0.75, ttlMs: 30 * 60 * 1000,
    });
  }

  // word_count failure → the piece is too thin. Route to the substance
  // resolver with an expansion directive rather than holding the artifact.
  if (failed.has('word_count')) {
    bus.post('substance_weak', 'Piece below minimum length — expand thin sections with deeper evidence discussion, not padding', {
      postedBy: 'GATE', intensity: 0.6, ttlMs: 30 * 60 * 1000,
      payload: {
        gateReasons: input.gate.reasons,
        weakFindings: [`Expand under-developed sections: the piece is below its minimum length — deepen evidence discussion and implications rather than padding`],
      },
    });
  }

  // novlangue_density → route the flagged terms into the copy-editor's
  // style_violation batch. The true-name table is a semantic explanation,
  // not a drop-in string — the LLM editor reformulates the sentence.
  if (failed.has('novlangue_density')) {
    const novlangue = detectNovlangue(ctx.html);
    for (const m of novlangue.matches.slice(0, 8)) {
      bus.post('style_violation', `novlangue: "${m.term}" → ${m.trueName}`, {
        postedBy: 'NOVLANGUE_GATE', intensity: 0.5, ttlMs: 30 * 60 * 1000,
        payload: { gate: 'novlangue', match: m.term, suggestion: `replace with plain language (${m.trueName})` },
      });
    }
  }

  // thesis_adherence → the verdict breached the evidence-bound thesis.
  // Route to the substance resolver with an explicit narrowing directive —
  // the same repair channel as DA objections, but the fix is scope, not
  // prose. If the verdict still breaches after revision, the regen round
  // re-analyses with the bound statement in priorFailureFeedback.
  if (failed.has('thesis_adherence')) {
    const breachDetail = input.gate.checks.find(c => c.checkType === 'thesis_adherence')?.details ?? '';
    bus.post('substance_weak', `Verdict exceeds the evidence-bound thesis — narrow the claim to what the corpus supports`, {
      postedBy: 'GATE', intensity: 0.9, ttlMs: 30 * 60 * 1000,
      payload: {
        gateReasons: input.gate.reasons,
        weakFindings: [`THESIS BREACH: ${breachDetail} — narrow the verdict and central claims to the bound thesis; remove causal/scope assertions the corpus does not support`],
      },
    });
  }

  // Substance needs: DA challenges + weak panel findings + quality gate.
  const daScore = input.devilsAdvocate?.publishabilityScore;
  const fatalChallenges = input.devilsAdvocate?.fatalChallenges ?? 0;
  const weakFindings = (input.criticPanel?.dimensions ?? [])
    .filter(d => d.mustFix || d.score <= 4)
    .flatMap(d => d.findings.slice(0, 3).map(f => `[${d.dimension}] ${f}`));
  const substanceNeeded = (daScore !== undefined && daScore < 50)
    || fatalChallenges > 0
    || (failed.has('quality_score') && (input.gate.metrics.qualityScore ?? 100) < 65)
    || weakFindings.length > 0;
  if (substanceNeeded) {
    bus.post('substance_weak', 'Adversarial/editorial objections require content revision', {
      postedBy: 'GATE', intensity: 0.85, ttlMs: 30 * 60 * 1000,
      payload: {
        gateReasons: input.gate.reasons,
        daChallenges: input.devilsAdvocate?.topChallenges,
        killShot: input.devilsAdvocate?.killShot,
        weakFindings,
      },
    });
  }

  // Style violations as signals — copy editor resolves them in one batch.
  const styleCheck = runStyleGates(ctx.html);
  for (const v of styleCheck.violations.slice(0, 10)) {
    bus.post('style_violation', `${v.gate}: "${v.match}" → ${v.suggestion}`, {
      postedBy: 'STYLE_GATES', intensity: 0.4, ttlMs: 30 * 60 * 1000,
      payload: { gate: v.gate, match: v.match, suggestion: v.suggestion },
    });
  }

  // ── Register resolvers ──
  bus.registerResolver('scenario_invalid', (_signal: AgentSignal, c: RevisionCtx) => {
    if (!c.input.centralScenario) return { resolved: false, note: 'no persisted decision to re-render from' };
    const res = repairCentralScenarioImpl(c.html, c.input.centralScenario, c.input.sourceCount);
    if (res.changed) { c.html = res.html; return { resolved: true, note: 'block re-rendered from persisted decision' }; }
    return { resolved: false, note: 'guard failed or already consistent' };
  });

  bus.registerResolver('citation_gap', (_signal: AgentSignal, c: RevisionCtx) => {
    if (!c.input.analysis || !c.input.sources?.length) return { resolved: false, note: 'analysis/sources unavailable' };
    const before = citationCount(c.html);
    const repaired = repairCitations(c.html, c.input.analysis, c.input.sources);
    if (repaired.citationsBackfilled + repaired.citationsInjected > 0 && citationCount(repaired.html) > before) {
      c.html = repaired.html;
      return { resolved: true, note: `+${repaired.citationsBackfilled} backfilled, +${repaired.citationsInjected} injected` };
    }
    return { resolved: false, note: 'no citations added' };
  });

  bus.registerResolver('substance_weak', async (signals: AgentSignal[], c: RevisionCtx) => {
    if (c.input.budgetConstrained) return { resolved: false, note: 'budget constrained' };
    const p = signals[0]?.payload ?? {};
    const rev = await reviseForFindings(c.html, {
      gateReasons: (p.gateReasons as string[]) ?? c.input.gate.reasons,
      daChallenges: (p.daChallenges as { type: string; text: string }[]) ?? c.input.devilsAdvocate?.topChallenges,
      killShot: (p.killShot as string) ?? c.input.devilsAdvocate?.killShot,
      weakFindings: (p.weakFindings as string[]) ?? weakFindings,
    });
    c.costUsd += rev.costUsd;
    if (rev.applied > 0) {
      c.html = rev.html;
      return { resolved: true, note: `${rev.applied} revision edit(s) applied (${rev.skipped} rejected)` };
    }
    return { resolved: false, note: `0 edits applied (${rev.skipped} rejected)` };
  }, { batch: true });

  bus.registerResolver('style_violation', async (signals: AgentSignal[], c: RevisionCtx) => {
    if (c.input.budgetConstrained) return { resolved: false, note: 'budget constrained' };
    const violations = signals.map((s: AgentSignal) => ({
      gate: String(s.payload?.gate ?? ''), pattern: '', match: String(s.payload?.match ?? ''),
      position: 0, suggestion: String(s.payload?.suggestion ?? ''),
    }));
    const copy = await copyEditHtml(c.html, { violations, editorialFindings: weakFindings.slice(0, 3) });
    c.costUsd += copy.costUsd;
    if (copy.applied > 0) {
      c.html = copy.html;
      const after = runStyleGates(c.html);
      return { resolved: true, note: `${copy.applied} edit(s) — violations ${violations.length} → ${after.violations.length}` };
    }
    return { resolved: false, note: `0 edits applied (${copy.skipped} rejected)` };
  }, { batch: true });

  bus.registerResolver('length_excess', async (_signals: AgentSignal[], c: RevisionCtx) => {
    if (c.input.budgetConstrained) return { resolved: false, note: 'budget constrained' };
    try {
      const { compressForLength } = await import('./compressor');
      const capMatch = c.input.gate.checks.find(k => k.checkType === 'length_density')?.details.match(/cap (\d+)/);
      const r = await compressForLength(c.html, capMatch ? { capWords: Number(capMatch[1]) } : undefined);
      c.costUsd += r.costUsd;
      if (r.changed) {
        c.html = r.html;
        (c as RevisionCtx & { lengthCompressed?: boolean }).lengthCompressed = true;
        return { resolved: true, note: `compressed ${r.beforeWords}→${r.afterWords} words` };
      }
      return { resolved: false, note: r.reason ?? 'compression rejected' };
    } catch (err) {
      return { resolved: false, note: `compressor error: ${String((err as Error)?.message ?? err).slice(0, 120)}` };
    }
  }, { batch: true });

  // ── Sweep: goal-directed resolution — signals serving unmet mission
  // targets are boosted, bounded to one resolution per signal type. ──
  const mission: Mission = {
    goal: 'Pass the publication gate without weakening it',
    targets: { requireCentralScenario: input.requireCentralScenario, citationCoverage: 0.5, quality: 60 },
  };
  const sweep = await bus.sweep({
    mission,
    metrics: {
      citationCoverage: input.gate.metrics.citationCoverage,
      qualityScore: input.gate.metrics.qualityScore,
      centralScenarioOk: !failed.has('central_scenario'),
    },
    maxResolutions: 4,
    onResolve: (s, r) => {
      ctx.actions.push(`${s.type}: ${r.resolved ? 'resolved' : 'failed'} — ${r.note ?? ''}`.slice(0, 160));
      input.correctorOutcomes?.push({ corrector: s.type, resolved: r.resolved, note: (r.note ?? '').slice(0, 120) });
    },
  });

  // ── Final integrity guards — revert everything if revision regressed ──
  // An intentional compression may deduplicate repeated citation instances;
  // what must not regress is source representation. Non-compression repairs
  // keep the stricter instance-count invariant.
  const lengthCompressed = (ctx as RevisionCtx & { lengthCompressed?: boolean }).lengthCompressed === true;
  const citationRegressed = lengthCompressed
    ? citationSourceCount(ctx.html) < Math.ceil(originalCitationSources * 0.8)
    : citationCount(ctx.html) < originalCitations;
  // Compression is measured against a substance floor, not 80% of an overlong
  // original — otherwise every successful word_cap fix would self-revert.
  const wordsCollapsed = lengthCompressed
    ? wordCount(ctx.html) < 800
    : wordCount(ctx.html) < originalWords * 0.8;
  let scenarioBroken = false;
  if (input.requireCentralScenario || input.centralScenario) {
    const rendered = parseEditorialInquiry(ctx.html)?.centralScenario;
    scenarioBroken = !rendered?.name || !rendered.description || !rendered.rationale
      || !rendered.horizon || !rendered.confidence;
  }
  if (citationRegressed || wordsCollapsed || scenarioBroken) {
    return {
      html: input.html,
      changed: false,
      actions: [...ctx.actions, `REVERTED: integrity guard failed (citations ${citationRegressed}, words ${wordsCollapsed}, scenario ${scenarioBroken})`],
      costUsd: ctx.costUsd,
    };
  }

  return { html: ctx.html, changed: ctx.html !== input.html, actions: ctx.actions, costUsd: ctx.costUsd };
}

// ── REGENERATION ROUND (escalation after revision) ─────────────────────
// When the gate still fails on substance — not on missing evidence — the
// orchestrator regenerates the analysis ONCE on the same corpus with the
// gate findings injected as mandatory corrections (best-of-N with memory,
// not a blind retry). These helpers decide whether a rewrite can help,
// build the feedback payload, and score attempts for stagnation detection.

/** Check types a rewrite on the same corpus can never fix — the corpus or
 *  evidence itself is the problem; the topic needs replacement, not edits.
 *  corpus_core_evidence: the relevance screen found too few semantically
 *  core sources — a rewrite re-reads the same pool and cannot add core
 *  evidence (observed: 1.5°C memo regen re-analyzed 7/8-min core corpus,
 *  reproduced trust 40, ~$0.24 for a guaranteed hold). */
const EVIDENCE_BOUND_CHECKS = new Set(['source_depth', 'corpus_core_evidence']);
/** DA challenge types that only NEW retrieval can repair — a rewrite on the
 * same corpus can at best rephrase the unsupported claim. `missing_warrant`
 * stays excluded: a warrant can sometimes be made explicit from existing
 * sources. `non_evidence` (no source support) and `cascade_extrapolation`
 * (speculation stacked on speculation) are the hard evidence-bound ones. */
const EVIDENCE_BOUND_CHALLENGE_TYPES = new Set(['non_evidence', 'cascade_extrapolation']);

/** Checks a same-corpus rewrite cannot fix because the artifact re-renders
 *  identically — central_scenario is a render-vs-decision consistency check
 *  owned by the deterministic re-render resolver. Observed live: both paid
 *  items burned a full ~25–35min regen on a pure render-drift failure. */
const RENDER_BOUND_CHECKS = new Set(['central_scenario', 'evaluation_freshness']);

export interface RegenDecision {
  regenerate: boolean;
  reason: string;
}

/** Normalized DA failure signature — verdict + fatal band + sorted challenge
 *  types. Two attempts producing the same signature reproduced the same
 *  adversarial failure: the rewrite changed nothing that matters. */
export function daFailureSignature(da?: {
  verdict?: string;
  fatalChallenges?: number;
  topChallenges?: { type: string }[];
} | null): string | null {
  if (!da?.verdict) return null;
  const types = (da.topChallenges ?? []).map(c => c.type).filter(Boolean).sort().join('+');
  const fatals = Math.min(da.fatalChallenges ?? 0, 9);
  return `${da.verdict}|f${fatals}|${types}`.slice(0, 200);
}

export function shouldRegenerate(args: {
  gate: PublicationGateResult;
  refusal?: boolean;
  budgetConstrained?: boolean;
  devilsAdvocate?: { publishabilityScore?: number; fatalChallenges?: number; verdict?: string; topChallenges?: { type: string; text: string }[] };
  qualityScore: number;
  trustScore: number;
  /** Experience-bank signal: a prior same-signature regen already proved
   *  futile on a related question — rewriting reproduced the identical DA
   *  failure. Skip rather than burn another full pipeline pass. */
  regenFutile?: boolean;
}): RegenDecision {
  const { gate } = args;
  if (gate.decision === 'publish') return { regenerate: false, reason: 'gate passed' };
  if (args.refusal) return { regenerate: false, reason: 'pipeline refused — evidence-bound' };
  if (args.budgetConstrained) return { regenerate: false, reason: 'budget constrained' };

  const failed = new Set(gate.checks.filter(c => !c.passed).map(c => c.checkType));
  if (failed.has('evaluation_availability')) return { regenerate: false, reason: 'required evaluation unavailable — retry evaluation, not analysis' };

  // A DA verdict whose top challenges are evidence-type cannot be repaired by
  // rewriting on the SAME frozen corpus — gap-fill retrieval is disabled on
  // regen (skipGapFillRetrieval) by design, so the identical unsupported
  // thesis is guaranteed to come back. Observed on the S38b paid run: DA kill
  // shot "none of the 20 sources support the central claim" → regen on the
  // same 44 seeds → same failure → HELD. Evidence-bound failures fall back to
  // the next candidate / fresh-scout retry, same as source_depth.
  const daTypes = (args.devilsAdvocate?.topChallenges ?? []).map(c => c.type);
  const evidenceTypes = daTypes.filter(t => EVIDENCE_BOUND_CHALLENGE_TYPES.has(t)).length;
  if (
    ['major_revision', 'reject'].includes(args.devilsAdvocate?.verdict ?? '')
    && daTypes.length > 0
    && evidenceTypes >= Math.ceil(daTypes.length / 2)
  ) {
    return { regenerate: false, reason: `DA verdict is evidence-bound (${evidenceTypes}/${daTypes.length} evidence-type challenges) — regen on fixed corpus cannot add sources; replace candidate` };
  }

  // Learned futility: the experience bank holds 'regen' entries written when
  // a same-corpus regen reproduced the identical DA failure signature. If a
  // related question already paid for that lesson, don't pay again.
  if (args.regenFutile) {
    return { regenerate: false, reason: 'prior same-signature regen proved futile (experience bank) — hold fast' };
  }

  // Corpus too thin — regeneration reuses the same seed corpus, so it cannot
  // add sources. This is a topic-level failure, not a writing failure.
  const evidenceBoundHit = [...EVIDENCE_BOUND_CHECKS].find(c => failed.has(c));
  if (evidenceBoundHit) {
    return { regenerate: false, reason: `${evidenceBoundHit} failed — evidence-bound, candidate should be replaced` };
  }
  // Deep-evidence failure: claims are unsupportable by the retrieved corpus.
  if (failed.has('trust_score') && gate.metrics.trustScore < 40) {
    return { regenerate: false, reason: `trust ${gate.metrics.trustScore} < 40 — corpus cannot support claims` };
  }

  const actionable = [...failed].filter(c => !RENDER_BOUND_CHECKS.has(c));
  const substance = actionable.length > 0
    || (args.devilsAdvocate?.fatalChallenges ?? 0) > 0
    || (args.devilsAdvocate?.publishabilityScore ?? 100) < 50
    || args.qualityScore < 65;
  if (!substance) {
    return {
      regenerate: false,
      reason: failed.size > 0
        ? `only render-bound failure(s): ${[...failed].join(',')} — deterministic resolvers own these`
        : 'no actionable substance failure',
    };
  }

  // P1-B targeted regen: only when the artifact is within 5 points of the
  // quality bar (72 pending Conformal calibration) OR already in 'revise'
  // territory (non-hard failures only = near-pass by construction), AND
  // the motive is a repairable substance failure — every evidence-bound
  // and render-bound motive already returned false above. Run-11 evidence:
  // systematic regen cost +$1.1 and +38min per run, adopted twice without
  // changing the gate decision. Far-from-bar holds go straight to the
  // next pre-validated candidate.
  const QUALITY_BAR = Number(process.env.NOMOSX_QUALITY_BAR ?? 72);
  const nearBar = gate.decision === 'revise' || args.qualityScore >= QUALITY_BAR - 5;
  if (!nearBar) {
    return {
      regenerate: false,
      reason: `quality ${args.qualityScore} is >5pts below bar ${QUALITY_BAR} (gate=${gate.decision}) — not a targeted-regen candidate; next candidate instead`,
    };
  }
  return { regenerate: true, reason: `substance failure within 5pts of bar: ${actionable.join(',') || 'readiness'}` };
}

/** Monotone witness for the escalation loop: a regenerated artifact is
 *  adopted only if it strictly improves on the previous attempt. */
export function attemptScore(args: {
  gate: PublicationGateResult;
  trustScore: number;
  qualityScore: number;
}): number {
  const gateRank = args.gate.decision === 'publish' ? 200 : args.gate.decision === 'revise' ? 100 : 0;
  const passedChecks = args.gate.checks.filter(c => c.passed).length;
  return gateRank + passedChecks * 5 + args.trustScore + args.qualityScore;
}

/**
 * P1-B independent winner judge — the original-vs-regen choice is a
 * winner's-curse trap when made on composite scores alone (the artifact
 * that tried harder tends to score higher on its own evaluators). One
 * bounded LLM call compares the two attempts blind to which is which
 * ordering bias: both are labeled ATTEMPT A/B deterministically by hash
 * so the judge cannot pattern-match "regen = better". Returns the chosen
 * attempt label + reason; null on any failure (caller falls back to the
 * monotone attemptScore witness).
 */
export async function judgeRegenWinner(args: {
  question: string;
  original: { verdict?: string; throughLine?: string; gateFails: string[]; trustScore: number; qualityScore: number };
  regen: { verdict?: string; throughLine?: string; gateFails: string[]; trustScore: number; qualityScore: number };
  runId?: string;
}): Promise<{ winner: 'original' | 'regen'; reason: string; costUsd?: number; judgeFamily?: string } | null> {
  try {
    const { callLLM } = await import('../llm/unified-llm');
    const { parseJson } = await import('./json-utils');
    // Deterministic A/B assignment — the judge never learns which attempt
    // is the regeneration (position-bias guard).
    const flip = createHash('sha1').update(args.question + args.runId).digest()[0] % 2 === 0;
    const a = flip ? args.regen : args.original;
    const b = flip ? args.original : args.regen;
    const res = await callLLM({
      // Claude §2: the barrier's independent judge runs on Claude Sonnet 5.5
      // — a family that never produced the note. While the Anthropic account
      // is suspended the provider filter skips it and the cross-family chain
      // lands on the verification family (DeepSeek V4 Pro) instead.
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      task: 'fact_check',
      jsonMode: true,
      temperature: 0.1,
      maxTokens: 400,
      maxCostUsd: 0.02,
      runId: args.runId,
      traceName: 'regen_winner_judge',
      messages: [
        {
          role: 'system',
          content: `You are an independent editor choosing between two versions of the same research note that both failed the publication gate. Pick the version CLOSER to publishable — deeper analysis, better evidence use, fewer unresolved defects. Output strict JSON: {"winner":"A"|"B","reason":"<one sentence>"}. Judge only the substance shown; scores are telemetry, not the verdict.`,
        },
        {
          role: 'user',
          content: [
            `QUESTION: ${args.question}`,
            `ATTEMPT A — trust ${a.trustScore} quality ${a.qualityScore} | failed checks: ${a.gateFails.join(', ') || 'none'}\nVERDICT: ${String(a.verdict ?? '').slice(0, 1200)}\nTHROUGH-LINE: ${String(a.throughLine ?? '').slice(0, 600)}`,
            `ATTEMPT B — trust ${b.trustScore} quality ${b.qualityScore} | failed checks: ${b.gateFails.join(', ') || 'none'}\nVERDICT: ${String(b.verdict ?? '').slice(0, 1200)}\nTHROUGH-LINE: ${String(b.throughLine ?? '').slice(0, 600)}`,
          ].join('\n\n'),
        },
      ],
    });
    const parsed = parseJson<{ winner?: string; reason?: string }>(res.content);
    if (parsed?.winner !== 'A' && parsed?.winner !== 'B') return null;
    const pickedRegen = (parsed.winner === 'A') === flip;
    return {
      winner: pickedRegen ? 'regen' : 'original',
      reason: String(parsed.reason ?? '').slice(0, 300),
      costUsd: res.costUsd,
      judgeFamily: (res as { provider?: string }).provider,
    };
  } catch {
    return null;
  }
}

/** Serializes the gate + adversarial findings into analyst-facing feedback
 *  for the regeneration attempt (injected via `priorFailureFeedback`). */
export function buildFailureFeedback(args: {
  gate: PublicationGateResult;
  devilsAdvocate?: {
    verdict?: string;
    publishabilityScore?: number;
    topChallenges?: { type: string; text: string }[];
    killShot?: string;
  };
  criticPanel?: { dimensions?: { dimension: string; score: number; findings: string[]; mustFix: boolean }[] };
  structuralEditor?: {
    overallStructure?: number;
    topSuggestions?: string[];
    topSectionIssues?: string[];
    topGaps?: string[];
  };
}): string {
  const parts: string[] = [`Gate decision: ${args.gate.decision}. Failed checks:`];
  for (const r of args.gate.reasons.slice(0, 8)) parts.push(`- ${r}`);

  // SEVA-style typed diagnoses — each failure carries its actionable fix.
  const diagnoses = (args.gate as { diagnoses?: { code: string; severity: string; checkType: string; fix: string }[] }).diagnoses;
  if (diagnoses?.length) {
    parts.push('Typed failure diagnoses (mandatory corrections):');
    for (const d of diagnoses.slice(0, 8)) parts.push(`- [${d.code}/${d.severity}] ${d.fix}`);
  }

  const da = args.devilsAdvocate;
  if (da) {
    if (typeof da.publishabilityScore === 'number') parts.push(`Devil's advocate publishability: ${da.publishabilityScore}/100.`);
    if (da.killShot) parts.push(`Strongest adversarial objection (MUST be addressed): ${da.killShot}`);
    for (const c of (da.topChallenges ?? []).slice(0, 5)) parts.push(`- [${c.type}] ${c.text}`);
  }

  const mustFix = (args.criticPanel?.dimensions ?? [])
    .filter(d => d.mustFix || d.score <= 4)
    .flatMap(d => d.findings.slice(0, 2).map(f => `[${d.dimension}] ${f}`));
  if (mustFix.length) {
    parts.push('Critic panel must-fix findings:');
    for (const f of mustFix.slice(0, 6)) parts.push(`- ${f}`);
  }

  // Structural editor findings (25% of the quality blend) — the regen must
  // rewrite with the narrative defects fixed, not just the gate's checklist.
  const se = args.structuralEditor;
  if (se && typeof se.overallStructure === 'number' && se.overallStructure < 75) {
    const seFindings = [
      ...(se.topSectionIssues ?? []).slice(0, 3),
      ...(se.topSuggestions ?? []).slice(0, 2),
      ...(se.topGaps ?? []).slice(0, 2),
    ];
    if (seFindings.length) {
      parts.push(`Structural editor findings (narrative scored ${se.overallStructure}/100 — fix in rewrite):`);
      for (const f of seFindings.slice(0, 6)) parts.push(`- ${f}`);
    }
  }

  return parts.join('\n').slice(0, 3000);
}
