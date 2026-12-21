/**
 * MiniCheck post-draft verification — a SEPARATE step, outside the pipeline
 * (directive 2026-12-21). MiniCheck on CPU costs ~17.7s/pair measured on real
 * v13 prose; a full artifact is 60-90 minutes of verifier time, which can
 * never fit inside the 90-minute pipeline budget. It therefore runs after
 * the draft is persisted (recovery snapshot), with its own 2h budget, and
 * writes stats.minicheckPublished back onto the pipelineRun row.
 *
 * The publication gate fails closed whenever NOMOSX_MINICHECK=1 and a
 * complete minicheckPublished is absent — so an artifact is `held` pending
 * this verification, and can never publish without it.
 */

export interface MinicheckVerifyInput {
  html: string;
  topSources: any[];
  readings: any[];
  /** Wall-clock budget for the whole verification (default 2h). */
  budgetMs?: number;
  label?: string;
}

export interface MinicheckPublishedStats {
  checked: number;
  pairsOffered: number;
  publishedClaims: number;
  supported: number;
  not_supported: number;
  unclear: number;
  unverified: number;
  unverifiableNoDoc: number;
  unsupportedRatio: number;
  durationMs: number;
  batchesFailed: number;
  coverageComplete: boolean;
  maxUnsupportedRatio: number;
  budgetExhausted?: boolean;
  unavailable?: boolean;
  error?: string;
}

export const MINICHECK_BUDGET_MS = Number(process.env.NOMOSX_MINICHECK_BUDGET_MS ?? 2 * 60 * 60 * 1000); // 2h

/**
 * Verify every cited published claim against its cited source document.
 * Returns the stats object the gate consumes — including the fail-closed
 * `unavailable` / `coverageComplete:false` shapes.
 */
export async function runMinicheckVerification(input: MinicheckVerifyInput): Promise<MinicheckPublishedStats | null> {
  const label = input.label ?? '[minicheck-verify]';
  const budgetMs = input.budgetMs ?? MINICHECK_BUDGET_MS;
  const started = Date.now();
  const { minicheckEnabled, minicheckCheck } = await import('../quant/minicheck-client');
  if (!minicheckEnabled()) return null;

  const { extractPublishedClaims } = await import('./claim-grounding');
  const { bestPassage } = await import('./devils-advocate');
  const published = extractPublishedClaims(input.html);
  const pairs: Array<{ claim: string; document: string }> = [];
  let unverifiableNoDoc = 0;
  for (const c of published) {
    const ref = c.sourceRef!;
    if (ref < 1 || ref > input.topSources.length) { unverifiableNoDoc++; continue; }
    const src: any = input.topSources[ref - 1];
    const doc = String(
      (input.readings as any[]).find(r => r.sourceId === src.id)?.extractedText
      ?? src.fullText ?? src.abstract ?? ''
    ).slice(0, 12000);
    if (doc.length < 200) { unverifiableNoDoc++; continue; }
    const claim = String(c.text ?? '').replace(/\[SRC-\d+\]/g, '').trim();
    // Measured 2026-12-20: cost is linear in document length on CPU —
    // 6.9s/pair at 500 chars, 15.5s at 1000, 44s at 3000. The claim-relevant
    // passage at 700 chars is the correct input AND ~4x cheaper.
    if (claim.length >= 20) pairs.push({ claim: claim.slice(0, 1000), document: bestPassage(doc, claim, 700) });
  }

  // Batch sizing — MEASURED on real v13 text (simulator, 2026-12-21):
  // 17.7s/pair worst case at 700 chars → 4 pairs ≈ 71s inside the 120s
  // client timeout with 40% margin.
  const MC_BATCH = 4;
  const allResults: Array<{ label: 'supported' | 'not_supported' | 'unclear'; score: number }> = [];
  let batchesFailed = 0, unverified = 0, durationMs = 0, budgetExhausted = false;
  for (let i = 0; i < pairs.length; i += MC_BATCH) {
    if (Date.now() - started > budgetMs) {
      budgetExhausted = true;
      unverified += pairs.length - i;
      console.warn(`${label} budget ${Math.round(budgetMs / 60000)}min exhausted at batch ${Math.floor(i / MC_BATCH) + 1}/${Math.ceil(pairs.length / MC_BATCH)} — remaining ${pairs.length - i} pairs unverified (fail-closed)`);
      break;
    }
    const batch = pairs.slice(i, i + MC_BATCH);
    const mc = await minicheckCheck(batch);
    if (mc) {
      allResults.push(...mc.results);
      durationMs += mc.durationMs;
      unverified += Math.max(0, batch.length - mc.results.length);
    } else {
      batchesFailed++;
      unverified += batch.length;
    }
  }

  if (allResults.length === 0) {
    return {
      unavailable: true, pairsOffered: pairs.length, publishedClaims: published.length,
      checked: 0, supported: 0, not_supported: 0, unclear: 0, unverified, unverifiableNoDoc,
      unsupportedRatio: 1, durationMs, batchesFailed, coverageComplete: false,
      maxUnsupportedRatio: Number(process.env.NOMOSX_MINICHECK_MAX_UNSUPPORTED ?? 0.1),
      budgetExhausted,
    };
  }

  const tally = { supported: 0, not_supported: 0, unclear: 0 };
  for (const v of allResults) tally[v.label] = (tally[v.label] ?? 0) + 1;
  // unclear / unverified / unverifiable all count as unsupported — silence
  // is not support — and stay in the denominator.
  const denominator = allResults.length + unverified + unverifiableNoDoc;
  const unsupportedRatio = denominator > 0
    ? (tally.not_supported + tally.unclear + unverified + unverifiableNoDoc) / denominator
    : 0;
  const stats: MinicheckPublishedStats = {
    checked: allResults.length,
    pairsOffered: pairs.length,
    publishedClaims: published.length,
    ...tally,
    unverified,
    unverifiableNoDoc,
    unsupportedRatio: Math.round(unsupportedRatio * 1000) / 1000,
    durationMs,
    batchesFailed,
    coverageComplete: batchesFailed === 0 && unverified === 0 && allResults.length === pairs.length,
    maxUnsupportedRatio: Number(process.env.NOMOSX_MINICHECK_MAX_UNSUPPORTED ?? 0.1),
    budgetExhausted,
  };
  console.log(`${label} ${stats.checked}/${pairs.length} pairs — ${tally.supported} supported / ${tally.not_supported} not / ${tally.unclear} unclear / ${unverified} unverified / ${unverifiableNoDoc} no-doc (${Math.round(unsupportedRatio * 100)}% unsupported) — ${(durationMs / 60000).toFixed(1)}min verifier time`);
  return stats;
}
