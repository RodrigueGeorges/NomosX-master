/**
 * POST-RENDER CITATION + GROUNDING block.
 * Extracted from pipeline-v2.ts — identical semantics. Deterministic chain:
 * citation repair → NLI claim grounding (remove mode) → re-grounding if the
 * removal improved the score → quant SVG injection → citation filter.
 *
 * Returns the mutated HTML. The trailing `void generatePrintHTML` +
 * `runPostRenderQualityGates` stay with the caller — the quality-gates
 * closure reads the pipeline's own `html` variable, which must be assigned
 * from the return value BEFORE it runs.
 */

import { generatePrintHTML } from '../pdf-export';
import { recordDegradedStep } from '../degraded-steps';

export interface CitationGroundingDeps {
  html: string;
  analysis: Record<string, any>;
  topSources: any[];
  readings: any[];
  stats: Record<string, any>;
  label: string;
  /** Live PipelineContext — grounding posts `claim_unverifiable` signals. */
  pipelineCtx: { postSignal: (...args: any[]) => void };
  bumpHtmlArtifact: () => void;
  tagEval: <T extends Record<string, any>>(entry: T, artifact: 'analysis' | 'html') => T;
  chartData: any[];
  /** Deterministic model results (quant-bridge) for the computed exhibit. */
  modelResults?: any[];
  /** Frozen quant snapshot (replay) — external verifiers stay deterministic. */
  frozenQuant?: unknown;
  /** Research question — topical guard for cited sources. */
  query?: string;
}

export async function runPostRenderCitationAndGrounding(deps: CitationGroundingDeps): Promise<string> {
  const { analysis, topSources, readings, stats, label, pipelineCtx, bumpHtmlArtifact, tagEval } = deps;
  let html = deps.html;

  // CITATION REPAIR: deterministically backfill missing [SRC-N] from analyst JSON
  try {
    const { repairCitations } = await import('../citation-repair');
    const repairResult = repairCitations(html, analysis, topSources);
    if (repairResult.citationsBackfilled + repairResult.citationsInjected + repairResult.numbersSanitized > 0) {
      html = repairResult.html;
      bumpHtmlArtifact();
      console.log(`${label} CITATION REPAIR: +${repairResult.citationsBackfilled} backfilled, +${repairResult.citationsInjected} injected, ${repairResult.numbersSanitized} numbers sanitized`);
      stats.citationRepair = {
        backfilled: repairResult.citationsBackfilled,
        injected: repairResult.citationsInjected,
        sanitized: repairResult.numbersSanitized,
      };
    }
  } catch (repairErr) {
    console.warn(`${label} CITATION REPAIR: failed (non-blocking):`, repairErr);
    recordDegradedStep(stats, 'CITATION_REPAIR', repairErr);
  }

  // CLAIM GROUNDING: deterministically verify each claim against its cited source (NLI, CPU-only)
  try {
    const { groundClaimsWithNLI } = await import('../claim-grounding');
    const groundingResult = await groundClaimsWithNLI(html, topSources, { mode: 'remove', readings });
    if (groundingResult.removedClaims > 0 || groundingResult.unsupported > 0) {
      html = groundingResult.html;
      bumpHtmlArtifact();
    }
    console.log(`${label} CLAIM GROUNDING: ${groundingResult.supported} supported, ${groundingResult.partial} partial, ${groundingResult.unsupported} unsupported, ${groundingResult.uncited} uncited → groundedness ${Math.round(groundingResult.groundedness * 100)}%, ${groundingResult.removedClaims} removed`);
    // Emit unverifiable claims as signals — collective awareness that
    // evidence is missing (resolvable by re-search at sweep checkpoints).
    if (groundingResult.unsupported > 0 || groundingResult.contradicted > 0) {
      pipelineCtx.postSignal('claim_unverifiable',
        `${groundingResult.unsupported} unsupported + ${groundingResult.contradicted} contradicted claims survived removal`,
        {
          postedBy: 'CLAIM_GROUNDING',
          intensity: Math.min(1, 0.4 + (groundingResult.unsupported + groundingResult.contradicted) * 0.05),
          ttlMs: 30 * 60 * 1000,
          payload: {
            unsupported: groundingResult.unsupported,
            contradicted: groundingResult.contradicted,
            claims: (groundingResult.claims ?? []).filter((c: any) => c.verdict === 'unsupported' || c.verdict === 'contradicted').slice(0, 5).map((c: any) => String(c.text ?? '').slice(0, 200)),
          },
        });
    }
    stats.claimGrounding = tagEval({
      supported: groundingResult.supported,
      partial: groundingResult.partial,
      unsupported: groundingResult.unsupported,
      uncited: groundingResult.uncited,
      contradicted: groundingResult.contradicted,
      groundedness: Math.round(groundingResult.groundedness * 100),
      flagged: groundingResult.removedClaims,
      removedByVerdict: groundingResult.removedByVerdict,
      deer: groundingResult.uncitedChecked ? {
        checked: groundingResult.uncitedChecked,
        supported: groundingResult.uncitedSupported,
        contradicted: groundingResult.uncitedContradicted,
      } : undefined,
    }, 'html');

    // Fix 2: Re-run grounding after removal to get clean score (bad claims are now gone)
    if (groundingResult.removedClaims > 0 && groundingResult.groundedness < 0.80) {
      console.log(`${label} CLAIM GROUNDING: ${groundingResult.removedClaims} claims removed — re-running grounding on clean HTML`);
      const reGrounding = await groundClaimsWithNLI(html, topSources, { mode: 'remove', readings });
      if (reGrounding.groundedness > groundingResult.groundedness) {
        html = reGrounding.html;
        bumpHtmlArtifact();
        stats.claimGrounding = tagEval({
          supported: reGrounding.supported,
          partial: reGrounding.partial,
          unsupported: reGrounding.unsupported,
          uncited: reGrounding.uncited,
          contradicted: reGrounding.contradicted,
          groundedness: Math.round(reGrounding.groundedness * 100),
          flagged: groundingResult.removedClaims + reGrounding.removedClaims,
          removedByVerdict: {
            ...(groundingResult.removedByVerdict ?? {}),
            ...Object.fromEntries(Object.entries(reGrounding.removedByVerdict ?? {}).map(([k, v]) => [k, (groundingResult.removedByVerdict?.[k] ?? 0) + (v as number)])),
          },
          deer: reGrounding.uncitedChecked ? {
            checked: reGrounding.uncitedChecked,
            supported: reGrounding.uncitedSupported,
            contradicted: reGrounding.uncitedContradicted,
          } : undefined,
        }, 'html');
        console.log(`${label} CLAIM GROUNDING: re-grounding improved ${Math.round(groundingResult.groundedness * 100)}% → ${Math.round(reGrounding.groundedness * 100)}%`);
      }
    }
  } catch (groundErr) {
    console.warn(`${label} CLAIM GROUNDING: failed (non-blocking):`, groundErr);
    recordDegradedStep(stats, 'CLAIM_GROUNDING', groundErr);
  }

  // QUANT: inject SVG charts from primary data
  if (deps.chartData.length > 0) {
    try {
      const { injectQuantSection } = await import('../svg-charts');
      html = injectQuantSection(html, deps.chartData);
      stats.quantCharts = deps.chartData.length;
      console.log(`${label} QUANT CHARTS: ${deps.chartData.length} SVG charts injected into HTML`);
    } catch (err) {
      console.warn(`${label} QUANT CHARTS: injection failed (non-blocking):`, err);
      recordDegradedStep(stats, 'QUANT_CHARTS', err);
    }
  }

  // COMPUTED EXHIBIT (lever 7): every published note carries one piece
  // produced by code — model-results table when quant-bridge ran, plus the
  // evidence-base composition computed from the retained corpus.
  try {
    const { buildComputedExhibit, injectComputedExhibit } = await import('../computed-exhibit');
    const exhibit = buildComputedExhibit({
      modelResults: deps.modelResults,
      topSources,
      readings,
    });
    if (exhibit.html) {
      html = injectComputedExhibit(html, exhibit.html);
      bumpHtmlArtifact();
      stats.computedExhibit = exhibit.kind;
      console.log(`${label} COMPUTED EXHIBIT: ${exhibit.kind} injected into HTML`);
    }
  } catch (err) {
    console.warn(`${label} COMPUTED EXHIBIT: failed (non-blocking):`, err);
    recordDegradedStep(stats, 'COMPUTED_EXHIBIT', err);
  }
  stats.htmlLength = html.length;

  // TOPICAL CITATION GUARD: a source cited in the final artifact must be
  // topically relevant to the research question. Replaced the lexical
  // one-common-word rule (PR #60 review): a single shared non-generic word
  // kept patents/pension papers cited in AI-policy notes. Now the same
  // instrument as the corpus screen — cross-encoder reranker score on
  // (question, source), conformal threshold, hard stop on error: a topical
  // guard that cannot verify is worse than none, because citations to
  // off-topic sources are how unsupported claims get laundered.
  {
    const queryText = String(deps.query ?? '');
    if (queryText.trim().length >= 10) {
      const citedRefs = new Set<number>();
      for (const m of html.matchAll(/\[SRC-(\d+)\]/g)) citedRefs.add(parseInt(m[1], 10));
      if (citedRefs.size > 0) {
        const { rerankAll } = await import('../reranker');
        const { activeRerankThreshold } = await import('../conformal');
        const { threshold, source: threshSource } = activeRerankThreshold();
        const docs = [...citedRefs].sort((a, b) => a - b).map(ref => {
          const src: any = topSources[ref - 1];
          return `${src?.title ?? ''} — ${(src?.abstract ?? '').slice(0, 600)}`;
        });
        const refList = [...citedRefs].sort((a, b) => a - b);
        // null = service failure — no catch, no degraded step: the run dies
        // here rather than ship citations nobody verified (mode fermé)
        const rr = await rerankAll(queryText, docs);
        if (!rr) {
          throw new Error('capability_insufficient: topical citation guard — reranker service failed, cited sources unverifiable');
        }
        const offTopicRefs = new Set<number>();
        refList.forEach((ref, i) => {
          const score = rr.scores[i] ?? 0;
          if (score < threshold) offTopicRefs.add(ref);
        });
        if (offTopicRefs.size > 0) {
          html = html.replace(/\[SRC-(\d+)\]/g, (tok, ref) => (offTopicRefs.has(parseInt(ref, 10)) ? '' : tok));
          html = html.replace(/[ 	]{2,}/g, ' ');
          bumpHtmlArtifact();
        }
        stats.topicalCitationGuard = {
          stripped: offTopicRefs.size,
          refs: [...offTopicRefs].sort((a, b) => a - b),
          method: 'reranker-conformal',
          threshold, thresholdSource: threshSource,
          scores: Object.fromEntries(refList.map((ref, i) => [ref, Math.round((rr.scores[i] ?? 0) * 1000) / 1000])),
        };
        console.log(`${label} TOPICAL CITATION GUARD (reranker@${threshold.toFixed(3)} ${threshSource}): ${offTopicRefs.size}/${refList.length} cited sources below threshold${offTopicRefs.size ? ` — stripped SRC ${[...offTopicRefs].sort((a, b) => a - b).join(',')}` : ''}`);
      }
    }
  }

  // P1.1: Post-generation citation filter — back-track implicit citations + flag uncited claims
  try {
    const { applyCitationFilter } = await import('../citation-filter');
    const filterResult = applyCitationFilter(html);
    if (filterResult.backtrackedClaims > 0 || filterResult.removedSentences > 0) {
      html = filterResult.filteredHtml;
      bumpHtmlArtifact();
      console.log(`${label} CITATION FILTER: +${filterResult.backtrackedClaims} backtracked, -${filterResult.removedSentences} removed, coverage ${filterResult.citationCoverageBefore * 100 | 0}%→${filterResult.citationCoverageAfter * 100 | 0}%`);
    }
    stats.citationFilter = {
      backtracked: filterResult.backtrackedClaims,
      removed: filterResult.removedSentences,
      coverageBefore: Math.round(filterResult.citationCoverageBefore * 100),
      coverageAfter: Math.round(filterResult.citationCoverageAfter * 100),
    };
  } catch (err) {
    console.warn(`${label} CITATION FILTER: failed (non-blocking):`, err);
    recordDegradedStep(stats, 'CITATION_FILTER', err);
  }
  // MINICHECK PUBLISHED-CLAIMS (P0-4): verify the sentences that actually
  // ship — post citation-repair, post grounding removal, post citation
  // filter — against their cited source documents. The reader-time shadow
  // measures extractions that may never be published; this measures the
  // artifact. Recorded for calibration AND surfaced to the publication
  // gate: when NOMOSX_MINICHECK=1 the gate fails closed on materially
  // unsupported published claims or on verifier unavailability.
  if (!deps.frozenQuant) {
    try {
      const { minicheckEnabled, minicheckCheck } = await import('../../quant/minicheck-client');
      if (minicheckEnabled()) {
        const { extractPublishedClaims } = await import('../claim-grounding');
        const published = extractPublishedClaims(html);
        const pairs: Array<{ claim: string; document: string }> = [];
        // Full coverage of every cited published claim — a 12-pair sample
        // certified at most a fraction of the artifact. Batching happens
        // below the client cap (6 pairs/call ≈ 30-40s vs 120s timeout).
        // Claims skipped for lack of a document are NOT free passes — they
        // are unverifiable, counted as unsupported, and stay in the ratio
        // denominator. A cited claim whose source carried no readable text
        // is exactly the material this verifier exists to catch.
        let unverifiableNoDoc = 0;
        const { bestPassage } = await import('../devils-advocate');
        for (const c of published) {
          const ref = c.sourceRef!;
          if (ref < 1 || ref > topSources.length) { unverifiableNoDoc++; continue; }
          const src: any = topSources[ref - 1];
          const doc = String(
            (readings as any[]).find(r => r.sourceId === src.id)?.extractedText
            ?? src.fullText ?? src.abstract ?? ''
          ).slice(0, 12000);
          if (doc.length < 200) { unverifiableNoDoc++; continue; }
          const claim = String(c.text ?? '').replace(/\[SRC-\d+\]/g, '').trim();
          // MiniCheck is a passage verifier — and on CPU its cost is linear
          // in document length, MEASURED 2026-12-20: 6.9s/pair at 500 chars,
          // 11.8s at 800, 15.5s at 1000, 44s at 3000. Full documents (the
          // v13 behaviour) made every batch mathematically unfinishable
          // inside the 120s client timeout — the verifier never measured
          // anything in-run. The claim-relevant passage at 700 chars is both
          // the methodologically correct input AND ~4x cheaper.
          if (claim.length >= 20) pairs.push({ claim: claim.slice(0, 1000), document: bestPassage(doc, claim, 700) });
        }
        // Batch sizing — MEASURED on real v13 text via the simulator
        // (2026-12-21): 17.7s/pair worst case at 700 chars (real prose is
        // slower than synthetic probe text), so 4 pairs = ~71s inside the
        // 120s client timeout with 40% margin; 6 pairs measured 106s — no
        // margin, and 2/3 batches timed out under machine load. One batch
        // failure does not void the others, but a batch that returns
        // nothing is recorded as unverified coverage.
        const MC_BATCH = 4;
        const allResults: Array<{ label: 'supported' | 'not_supported' | 'unclear'; score: number }> = [];
        let batchesFailed = 0, unverified = 0, durationMs = 0;
        for (let i = 0; i < pairs.length; i += MC_BATCH) {
          const batch = pairs.slice(i, i + MC_BATCH);
          const mc = await minicheckCheck(batch);
          if (mc) {
            allResults.push(...mc.results);
            durationMs += mc.durationMs;
            // A short count inside a "successful" batch is still unverified
            // coverage — silence is not support.
            unverified += Math.max(0, batch.length - mc.results.length);
          } else {
            batchesFailed++;
            unverified += batch.length;
          }
        }
        const mc = allResults.length > 0 ? { results: allResults, checked: allResults.length, durationMs } : null;
        if (mc) {
          const tally = { supported: 0, not_supported: 0, unclear: 0 };
          for (const v of mc.results) tally[v.label] = (tally[v.label] ?? 0) + 1;
          // unclear counts as unsupported — "the verifier cannot tell" is
          // not evidence the claim holds. Unverified (failed batches, short
          // counts) and unverifiable (no usable document) claims count as
          // unsupported too, and ALL of them stay in the denominator — a
          // claim the verifier never judged cannot certify itself.
          const denominator = mc.checked + unverified + unverifiableNoDoc;
          const unsupportedRatio = denominator > 0
            ? (tally.not_supported + tally.unclear + unverified + unverifiableNoDoc) / denominator
            : 0;
          stats.minicheckPublished = {
            checked: mc.checked,
            pairsOffered: pairs.length,
            publishedClaims: published.length,
            ...tally,
            unverified,
            unverifiableNoDoc,
            unsupportedRatio: Math.round(unsupportedRatio * 1000) / 1000,
            durationMs: mc.durationMs,
            batchesFailed,
            coverageComplete: batchesFailed === 0 && unverified === 0 && mc.checked === pairs.length,
            maxUnsupportedRatio: Number(process.env.NOMOSX_MINICHECK_MAX_UNSUPPORTED ?? 0.1),
          };
          console.log(`${label} MINICHECK published: ${mc.checked}/${pairs.length} pairs — ${tally.supported} supported / ${tally.not_supported} not / ${tally.unclear} unclear / ${unverified} unverified / ${unverifiableNoDoc} no-doc (${Math.round(unsupportedRatio * 100)}% unsupported incl. unclear+unverified)${batchesFailed ? ` — ${batchesFailed} batch(es) failed` : ''}`);
        } else {
          // Enabled but verifier unavailable → fail-closed signal for the gate.
          stats.minicheckPublished = { unavailable: true, pairsOffered: pairs.length, publishedClaims: published.length };
          recordDegradedStep(stats, 'MINICHECK_PUBLISHED', new Error('minicheck enabled but check returned null'));
        }
      }
    } catch (err) {
      console.warn(`${label} MINICHECK published failed:`, err);
      recordDegradedStep(stats, 'MINICHECK_PUBLISHED', err);
      stats.minicheckPublished = { unavailable: true, error: String(err).slice(0, 200) };
    }
  }

  void generatePrintHTML(html);

  return html;
}
