/**
 * MiniCheck post-draft verification — a SEPARATE step, outside the pipeline
 * (directive 2026-12-21). Runs after the draft is persisted, with its own
 * 2h budget, writes stats.minicheckPublished onto the pipelineRun row.
 *
 * Reference-text correction (same directive): verification runs against the
 * FULL document reassembled from SourceChunk — methodology, results and
 * discussion included — not the 8000-char head the reader's extractedText
 * carries. Each claim is verified against the top 3 passages (keyword +
 * embedding hybrid, sentence-boundary windows of ~1000 chars), stopping at
 * the first supporting passage. A fact supported nowhere in its document is
 * unsupported; a fact supported after the 20000th character is supported.
 */

export interface ClaimVerdictDetail {
  claim: string;
  srcRef: number;
  verdict: 'supported' | 'not_supported' | 'unclear';
  passagesUsed: number;
  passageText: string;
  passageOffset: number;
  docIsFullText: boolean;
  docLength: number;
}

export interface MinicheckVerifyInput {
  html: string;
  topSources: any[];
  readings: any[];
  budgetMs?: number;
  label?: string;
  /** Audit hook — fired once per judged claim with the decisive passage.
   *  Production leaves it unset; measurement harnesses use it for flip
   *  accounting and rejection exports. */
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
  unsupportedRatio: number;
  durationMs: number;
  batchesFailed: number;
  coverageComplete: boolean;
  maxUnsupportedRatio: number;
  budgetExhausted?: boolean;
  unavailable?: boolean;
  error?: string;
  passageStats?: {
    rounds: number[];
    supportedAtRound: number[];
    meanPassagesPerClaim: number;
    fullTextClaims: number;
    abstractOnlyClaims: number;
  };
}

export const MINICHECK_BUDGET_MS = Number(process.env.NOMOSX_MINICHECK_BUDGET_MS ?? 2 * 60 * 60 * 1000); // 2h

/** Reassemble a source's full text from SourceChunk rows (ordered), or
 *  null when the corpus holds no chunks for it. */
export async function fullTextFromChunks(sourceId: string): Promise<string | null> {
  const { prisma } = await import('../db');
  const chunks = await prisma.sourceChunk.findMany({
    where: { sourceId },
    orderBy: { chunkIndex: 'asc' },
    select: { content: true },
  });
  if (chunks.length === 0) return null;
  // chunks may overlap by construction — newline-boundary concatenation is
  // the conservative reassembly: retrieval windows are sentence-cut
  // downstream, exact stitch fidelity is not required.
  return chunks.map(c => c.content).join('\n');
}

interface ClaimWork {
  claim: string;
  srcRef: number;
  doc: string;
  docIsFullText: boolean;
  passages?: import('./passage-retrieval').ScoredPassage[];
  verdict?: 'supported' | 'not_supported' | 'unclear';
  supportedAtRound?: number;
  passagesUsed?: number;
}

/**
 * Verify every cited published claim against the full text of its cited
 * source, top-3 passages with early stop. Returns the gate-consumed stats.
 */
export async function runMinicheckVerification(input: MinicheckVerifyInput): Promise<MinicheckPublishedStats | null> {
  const label = input.label ?? '[minicheck-verify]';
  const budgetMs = input.budgetMs ?? MINICHECK_BUDGET_MS;
  const started = Date.now();
  const { minicheckEnabled, minicheckCheck } = await import('../quant/minicheck-client');
  if (!minicheckEnabled()) return null;

  const { extractPublishedClaims } = await import('./claim-grounding');
  const { topPassages } = await import('./passage-retrieval');
  const published = extractPublishedClaims(input.html);

  // ── build per-claim work items against FULL documents (SourceChunk
  // reassembly first, readings/fulltext/abstract as fallback) ──
  const works: ClaimWork[] = [];
  let unverifiableNoDoc = 0;
  let fullTextClaims = 0, abstractOnlyClaims = 0;
  for (const c of published) {
    const ref = c.sourceRef!;
    if (ref < 1 || ref > input.topSources.length) { unverifiableNoDoc++; continue; }
    const src: any = input.topSources[ref - 1];
    const chunked = await fullTextFromChunks(src.id).catch(() => null);
    const fallback = String(
      (input.readings as any[]).find((r: any) => r.sourceId === src.id)?.extractedText
      ?? src.fullText ?? src.abstract ?? ''
    );
    const doc = (chunked && chunked.length > fallback.length) ? chunked : fallback;
    if (doc.length < 200) { unverifiableNoDoc++; continue; }
    const claim = String(c.text ?? '').replace(/\[SRC-\d+\]/g, '').trim();
    if (claim.length < 20) { unverifiableNoDoc++; continue; }
    const docIsFullText = doc.length > 8500;
    if (docIsFullText) fullTextClaims++; else abstractOnlyClaims++;
    works.push({ claim: claim.slice(0, 1000), srcRef: ref, doc, docIsFullText });
  }

  // ── passage selection per claim. Embeddings are cached PER DOCUMENT:
  // ~30 claims share each source text, and naive per-claim selection
  // re-embeds every window every time (measured: 18k sequential embeds
  // where ~900 unique ones suffice — the difference between a 2h and a
  // 3h+ measurement). Window embedding calls run 8-wide. ──
  const docGroups = new Map<string, ClaimWork[]>();
  for (const w of works) {
    const group = docGroups.get(w.doc) ?? [];
    group.push(w);
    docGroups.set(w.doc, group);
  }
  const { sentenceWindows } = await import('./passage-retrieval');
  const { embedText } = await import('./semantic-engine');
  const embedBatch = async (texts: string[]): Promise<number[][] | undefined> => {
    try {
      const out: number[][] = new Array(texts.length);
      for (let i = 0; i < texts.length; i += 8) {
        const slice = texts.slice(i, i + 8);
        const embs = await Promise.all(slice.map(t => embedText(t.slice(0, 1200)).catch(() => undefined)));
        embs.forEach((e, j) => { if (e) out[i + j] = e; });
      }
      return out.some(e => e) ? out : undefined;
    } catch { return undefined; }
  };
  for (const [doc, group] of docGroups) {
    const windows = sentenceWindows(doc, 1000);
    const windowEmbs = windows.length > 3 ? await embedBatch(windows) : undefined;
    const claimEmbs = await embedBatch(group.map(w => w.claim));
    for (let gi = 0; gi < group.length; gi++) {
      const w = group[gi];
      w.passages = await topPassages(doc, w.claim, {
        maxPassages: 3, maxChars: 1000,
        windowEmbeddings: windowEmbs,
        claimEmbedding: claimEmbs?.[gi],
      }).catch(() => undefined);
      if (!w.passages || w.passages.length === 0) {
        w.passages = [{ text: doc.slice(0, 1000), index: 0, lexical: 1, semantic: 0, combined: 1, approxOffset: 0 }];
      }
    }
  }
  console.log(`${label} passage selection done — ${works.length} claims over ${docGroups.size} documents`);

  // ── batched verification by rounds: round 1 = every claim's best
  // passage; claims not supported advance with their next passage. Early
  // stop per claim, batching preserved across claims. Batch failure retries
  // at halved sizes 4→2→1 (directive robustness): a single pair cannot hit
  // the 120s wall. ──
  const MC_BATCH = 4;
  let durationMs = 0;
  let batchesFailed = 0;
  let budgetExhausted = false;
  const roundSizes: number[] = [];
  const supportedAtRound = [0, 0, 0];

  async function runBatch(pairs: Array<{ claim: string; document: string }>): Promise<Array<{ label: 'supported' | 'not_supported' | 'unclear'; score: number }> | null> {
    const mc = await minicheckCheck(pairs);
    if (mc && mc.results.length >= pairs.length) { durationMs += mc.durationMs; return mc.results; }
    if (pairs.length === 1) { durationMs += mc?.durationMs ?? 0; return mc?.results ?? null; }
    // halve and retry — a batch that timed out at 4 stands at 2, and a
    // single pair cannot hit the wall at all
    const mid = Math.ceil(pairs.length / 2);
    const left = await runBatch(pairs.slice(0, mid));
    const right = await runBatch(pairs.slice(mid));
    if (!left && !right) return null;
    return [...(left ?? []), ...(right ?? [])];
  }

  const pending = new Set(works.map((_, i) => i));
  for (let round = 0; round < 3 && pending.size > 0; round++) {
    const roundIdx = [...pending];
    roundSizes.push(roundIdx.length);
    const jobs = roundIdx.map(i => ({
      workIdx: i,
      pair: {
        claim: works[i].claim,
        document: works[i].passages![round]?.text ?? works[i].passages![works[i].passages!.length - 1].text,
      },
    }));
    const batchStarts: number[] = [];
    for (let b = 0; b < jobs.length; b += MC_BATCH) batchStarts.push(b);
    let cursor = 0;
    const nextSlice = () => {
      if (cursor >= batchStarts.length) return null;
      if (Date.now() - started > budgetMs) {
        budgetExhausted = true;
        return null;
      }
      const b = batchStarts[cursor++];
      return { b, sliceJobs: jobs.slice(b, b + MC_BATCH) };
    };
    const worker = async () => {
      for (;;) {
        const unit = nextSlice();
        if (!unit) return;
        const { b, sliceJobs } = unit;
      const results = await runBatch(sliceJobs.map(j => j.pair));
      if (!results) {
        batchesFailed++;
        continue; // stay pending — after round 3 they count as unverified
      }
      for (let k = 0; k < sliceJobs.length; k++) {
        const w = works[sliceJobs[k].workIdx];
        const v = results[k];
        if (!v) continue;
        if (v.label === 'supported') {
          w.verdict = 'supported';
          w.supportedAtRound = round;
          w.passagesUsed = round + 1;
          supportedAtRound[round]++;
          pending.delete(sliceJobs[k].workIdx);
          input.onVerdict?.({ claim: w.claim, srcRef: w.srcRef, verdict: 'supported', passagesUsed: round + 1, passageText: sliceJobs[k].pair.document, passageOffset: w.passages?.[round]?.approxOffset ?? 0, docIsFullText: w.docIsFullText, docLength: w.doc.length });
        } else if (round === 2) {
          w.verdict = v.label === 'unclear' ? 'unclear' : 'not_supported';
          w.passagesUsed = 3;
          pending.delete(sliceJobs[k].workIdx);
          input.onVerdict?.({ claim: w.claim, srcRef: w.srcRef, verdict: w.verdict, passagesUsed: 3, passageText: sliceJobs[k].pair.document, passageOffset: w.passages?.[2]?.approxOffset ?? 0, docIsFullText: w.docIsFullText, docLength: w.doc.length });
        }
        // not_supported/unclear in rounds 0-1 → advances to the next passage
      }
      const done = works.length - pending.size;
      console.log(`${label} round ${round + 1} batch ${Math.floor(b / MC_BATCH) + 1}/${Math.ceil(jobs.length / MC_BATCH)} — ${done}/${works.length} settled, ${((Date.now() - started) / 60000).toFixed(1)}min elapsed`);
      }
    };
    await Promise.all([worker(), worker()]);
    if (budgetExhausted) {
      console.warn(`${label} budget exhausted round ${round + 1} — ${pending.size} claims unverified (fail-closed)`);
      break;
    }
  }

  const unverified = [...pending].length;
  let checked = 0;
  const tally = { supported: 0, not_supported: 0, unclear: 0 };
  let totalPassagesUsed = 0;
  for (const w of works) {
    if (!w.verdict) continue;
    checked++;
    tally[w.verdict]++;
    totalPassagesUsed += w.passagesUsed ?? 1;
  }
  const pairsOffered = works.length;
  const denominator = checked + unverified + unverifiableNoDoc;
  const unsupportedRatio = denominator > 0
    ? (tally.not_supported + tally.unclear + unverified + unverifiableNoDoc) / denominator
    : 0;

  const stats: MinicheckPublishedStats = {
    checked,
    pairsOffered,
    publishedClaims: published.length,
    ...tally,
    unverified,
    unverifiableNoDoc,
    unsupportedRatio: Math.round(unsupportedRatio * 1000) / 1000,
    durationMs,
    batchesFailed,
    coverageComplete: batchesFailed === 0 && unverified === 0 && checked === pairsOffered,
    maxUnsupportedRatio: Number(process.env.NOMOSX_MINICHECK_MAX_UNSUPPORTED ?? 0.1),
    budgetExhausted,
    passageStats: {
      rounds: roundSizes,
      supportedAtRound,
      meanPassagesPerClaim: checked ? +(totalPassagesUsed / checked).toFixed(2) : 0,
      fullTextClaims,
      abstractOnlyClaims,
    },
  };
  console.log(`${label} ${checked}/${pairsOffered} claims — ${tally.supported} supported / ${tally.not_supported} not / ${tally.unclear} unclear / ${unverified} unverified / ${unverifiableNoDoc} no-doc (${Math.round(unsupportedRatio * 100)}%) — rounds ${roundSizes.join('>')}, supported@round ${supportedAtRound.join('/')}, mean ${stats.passageStats?.meanPassagesPerClaim} passages/claim — ${(durationMs / 60000).toFixed(1)}min`);
  return stats;
}
