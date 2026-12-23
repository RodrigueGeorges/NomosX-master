/**
 * MiniCheck post-draft verification — a SEPARATE step, outside the pipeline
 * (directive 2026-12-21). Runs after the draft is persisted, with its own
 * 2h budget, writes stats.minicheckPublished onto the pipelineRun row.
 *
 * EXTRACT-FIRST verification (directive 2026-12-23): every cited fact is
 * verified against the numbered verbatim extract [SRC-N:Ek] the analyst
 * wrote it from — the extract (≤500 chars) plus one context sentence. The
 * 3-passage retrieval is gone from production: an extract reference that
 * does not resolve means the fact is removed, not re-searched. Retrieval
 * remains as a diagnostic tool only.
 *
 * Measurement-bug fixes (same directive):
 *  - runBatch keeps each pair's index through halving retries — a failed
 *    left half no longer shifts right-half verdicts onto wrong facts.
 *  - a fact whose batch ultimately fails counts as unverified against the
 *    artifact (coverage incomplete), never silently dropped.
 *  - the reported rate's denominator is ALL cited facts — rejects,
 *    unverified and extract-less included.
 */

export interface ClaimVerdictDetail {
  claim: string;
  srcRef: number;
  extractIdx: number | null;
  verdict: 'supported' | 'not_supported' | 'unclear';
  /** MiniCheck raw score (p_yes) — audit requires the score, not just the label */
  score: number | null;
  document: string;
  documentOffset: number;
  extractLength: number;
}

export interface MinicheckVerifyInput {
  html: string;
  topSources: any[];
  readings: any[];
  budgetMs?: number;
  label?: string;
  onVerdict?: (d: ClaimVerdictDetail) => void;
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
  /** cited facts with no resolvable extract reference — removed facts,
   *  counted against the artifact, never silently passed */
  unverifiableNoExtract: number;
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

/** Reassemble a source's full text from SourceChunk rows (ordered), or
 *  null when the corpus holds no chunks for it. Diagnostic/context use. */
export async function fullTextFromChunks(sourceId: string): Promise<string | null> {
  const { prisma } = await import('../db');
  const chunks = await prisma.sourceChunk.findMany({
    where: { sourceId },
    orderBy: { chunkIndex: 'asc' },
    select: { content: true },
  });
  if (chunks.length === 0) return null;
  return chunks.map(c => c.content).join('\n');
}

interface ClaimWork {
  claim: string;
  srcRef: number;
  extractIdx: number | null;
  document: string;
  documentOffset: number;
  extractLength: number;
  verdict?: 'supported' | 'not_supported' | 'unclear';
  score?: number | null;
}

/**
 * Verify every cited published claim against the verbatim extract it was
 * written from. Single round, batch retry 4→2→1 with index-keeping.
 */
export async function runMinicheckVerification(input: MinicheckVerifyInput): Promise<MinicheckPublishedStats | null> {
  const label = input.label ?? '[minicheck-verify]';
  const budgetMs = input.budgetMs ?? MINICHECK_BUDGET_MS;
  const started = Date.now();
  const { minicheckEnabled, minicheckCheck } = await import('../quant/minicheck-client');
  if (!minicheckEnabled()) return null;

  const { extractPublishedClaims } = await import('./claim-grounding');
  const { numberedExtracts, parseExtractRef, extractWithContext } = await import('./evidence-extracts');
  const published = extractPublishedClaims(input.html);

  // ── resolve each claim's extract reference ──
  const works: ClaimWork[] = [];
  let unverifiableNoExtract = 0;
  let unverifiableNoDoc = 0;
  const fullTextCache = new Map<string, string | null>();
  const readingBySourceId = new Map((input.readings as any[]).map((r: any) => [r.sourceId, r]));

  for (const c of published) {
    const rawText = String(c.text ?? '');
    const ref = parseExtractRef(rawText)
      ?? (c.sourceRef ? { srcRef: c.sourceRef, extractIdx: (c as any).extractIdx ?? null } : null);
    if (!ref || ref.srcRef < 1 || ref.srcRef > input.topSources.length) { unverifiableNoExtract++; continue; }
    const src: any = input.topSources[ref.srcRef - 1];
    const reading: any = readingBySourceId.get(src.id);
    const extracts = numberedExtracts(reading);

    let extractIdx = ref.extractIdx;
    let extract: string | null = null;
    if (extractIdx !== null && extractIdx >= 1 && extractIdx <= extracts.length) {
      extract = extracts[extractIdx - 1];
    }
    if (!extract) {
      // no valid extract reference — the fact is removed, not re-searched
      unverifiableNoExtract++;
      input.onVerdict?.({
        claim: rawText.replace(/\[SRC-\d+(?::E\d+)?\]/g, '').trim().slice(0, 300),
        srcRef: ref.srcRef, extractIdx, verdict: 'not_supported', score: null,
        document: '', documentOffset: -1, extractLength: 0,
      });
      continue;
    }

    // context sentence from the full text when available
    if (!fullTextCache.has(src.id)) {
      const chunked = await fullTextFromChunks(src.id).catch(() => null);
      const fallback = String(reading?.extractedText ?? src.fullText ?? src.abstract ?? '');
      fullTextCache.set(src.id, (chunked && chunked.length > fallback.length) ? chunked : (fallback || null));
    }
    const fullText = fullTextCache.get(src.id) ?? null;
    const { document, offset } = extractWithContext(extract, fullText);
    if (document.length < 30) { unverifiableNoDoc++; continue; }

    const claim = rawText.replace(/\[SRC-\d+(?::E\d+)?\]/g, '').trim();
    if (claim.length < 20) { unverifiableNoExtract++; continue; }
    works.push({
      claim: claim.slice(0, 1000),
      srcRef: ref.srcRef,
      extractIdx,
      document,
      documentOffset: offset,
      extractLength: extract.length,
    });
  }

  // ── batched verification, single round, index-keeping retries ──
  const MC_BATCH = 4;
  let durationMs = 0;
  let batchesFailed = 0;

  type Pair = { claim: string; document: string };
  /** Returns verdicts mapped by work index — indices travel WITH the pairs
   *  through halving, so a failed left half can never shift right-half
   *  verdicts onto the wrong facts (the v13 measurement bug). */
  async function runBatchIndexed(items: Array<{ workIdx: number; pair: Pair }>): Promise<void> {
    const mc = await minicheckCheck(items.map(i => i.pair));
    if (mc && mc.results.length >= items.length) {
      durationMs += mc.durationMs;
      items.forEach((it, k) => {
        const v = mc.results[k];
        if (!v) return;
        works[it.workIdx].verdict = v.label;
        // score must be p_yes — the service puts max(p_yes,p_no) in `score`
        // and the real p_yes in raw ("p_yes=0.xxxx") (minicheck_check.py)
        const m = String((v as any).raw ?? '').match(/p_yes=([0-9.]+)/);
        works[it.workIdx].score = m ? parseFloat(m[1]) : (typeof v.score === 'number' ? v.score : null);
      });
      return;
    }
    durationMs += mc?.durationMs ?? 0;
    if (items.length === 1) return; // single pair failed — stays unverified
    const mid = Math.ceil(items.length / 2);
    await runBatchIndexed(items.slice(0, mid));
    await runBatchIndexed(items.slice(mid));
  }

  const all = works.map((w, i) => ({ workIdx: i, pair: { claim: w.claim, document: w.document } }));
  let budgetExhausted = false;
  for (let b = 0; b < all.length; b += MC_BATCH) {
    if (Date.now() - started > budgetMs) {
      budgetExhausted = true;
      console.warn(`${label} budget exhausted — ${all.length - b} pairs unverified (fail-closed)`);
      break;
    }
    const slice = all.slice(b, b + MC_BATCH);
    const before = works.filter(w => w.verdict).length;
    await runBatchIndexed(slice);
    const after = works.filter(w => w.verdict).length;
    if (after - before < slice.length) batchesFailed++;
    if ((b / MC_BATCH) % 10 === 0 || b + MC_BATCH >= all.length) {
      console.log(`${label} batch ${Math.floor(b / MC_BATCH) + 1}/${Math.ceil(all.length / MC_BATCH)} — ${after}/${works.length} judged, ${((Date.now() - started) / 60000).toFixed(1)}min`);
    }
    input.onVerdict && slice.forEach(it => {
      const w = works[it.workIdx];
      if (w.verdict) {
        input.onVerdict!({
          claim: w.claim, srcRef: w.srcRef, extractIdx: w.extractIdx,
          verdict: w.verdict, score: w.score ?? null, document: w.document,
          documentOffset: w.documentOffset, extractLength: w.extractLength,
        });
      }
    });
  }

  // ── tally — the denominator is ALL cited facts (directive): supported,
  // rejected, unverified and extract-less alike ──
  const tally = { supported: 0, not_supported: 0, unclear: 0 };
  let checked = 0;
  for (const w of works) {
    if (!w.verdict) continue;
    checked++;
    tally[w.verdict]++;
  }
  const unverified = works.filter(w => !w.verdict).length;
  const totalCited = published.length;
  // unclear counts as unsupported everywhere — an undecidable verdict is
  // not evidence the claim holds
  const unsupportedTotal = tally.not_supported + tally.unclear + unverified + unverifiableNoExtract + unverifiableNoDoc;
  const unsupportedRatio = totalCited > 0 ? unsupportedTotal / totalCited : 1;
  const coverageComplete = unverified === 0;

  const stats: MinicheckPublishedStats = {
    checked,
    pairsOffered: works.length,
    publishedClaims: totalCited,
    supported: tally.supported,
    not_supported: tally.not_supported,
    unclear: tally.unclear,
    unverified,
    unverifiableNoDoc,
    unverifiableNoExtract,
    unsupportedRatio,
    durationMs,
    batchesFailed,
    coverageComplete,
    maxUnsupportedRatio: 0.1,
    budgetExhausted,
  };
  console.log(`${label} ${checked}/${works.length} judged — ${tally.supported} supported / ${tally.not_supported} not / ${tally.unclear} unclear / ${unverified} unverified / ${unverifiableNoExtract} no-extract — rate on full denominator ${(100 - unsupportedRatio * 100).toFixed(1)}% supported (${(durationMs / 60000).toFixed(1)}min)`);
  return stats;
}
