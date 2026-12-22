/**
 * Passage retrieval for claim verification (directive 2026-12-21).
 *
 * The v13 verification failure was structural: reader extractedText is the
 * first 8000 chars of a document, and the verifier measured claims against
 * the head of the text while the supporting evidence sat in methodology /
 * results / discussion — after the 20000th character. This module selects,
 * for a given claim, the top passages of the FULL document: candidate
 * windows are cut at sentence boundaries (max ~1000 chars), scored by
 * lexical overlap AND embedding cosine, and the best 3 are returned in
 * descending order. The caller verifies against each in turn and stops at
 * the first supporting passage.
 */

const STOP = new Set(('the,a,an,and,or,but,if,then,than,that,this,these,those,of,in,on,for,to,from,by,with,as,at,is,are,was,were,be,been,has,have,had,its,it,their,his,her,not,no,more,most,other,some,such,only,also,into,over,under,between,within,without,upon,about,against,through,during,before,after,above,below,up,down,out,off,again,further,once,le,la,les,de,des,du,et,ou,un,une,dans,pour,par,sur,avec,est,sont,au,aux').split(','));

function tokens(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)
    .filter(t => t.length > 2 && !STOP.has(t));
}

/**
 * Cut a document into sentence-boundary windows of at most maxChars.
 * Windows never split a sentence: a sentence crossing the boundary starts
 * the next window. Overlap of one sentence tail to preserve context
 * continuity at boundaries.
 */
export function sentenceWindows(doc: string, maxChars = 1000): string[] {
  const sentences = doc.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(s => s.length > 0);
  const windows: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur.length + s.length + 1 > maxChars && cur.length > 0) {
      windows.push(cur.trim());
      // one-sentence tail overlap for continuity
      const tailSentences = cur.split(/(?<=[.!?])\s+/);
      cur = (tailSentences[tailSentences.length - 1] ?? '').trim() + ' ' + s;
      if (cur.length > maxChars) cur = s; // a single oversized sentence stands alone
    } else {
      cur = cur ? cur + ' ' + s : s;
    }
  }
  if (cur.trim().length > 0) windows.push(cur.trim());
  return windows.filter(w => w.length >= 80);
}

function lexicalScore(claimTokens: Set<string>, window: string): number {
  if (claimTokens.size === 0) return 0;
  const wTokens = new Set(tokens(window));
  let hit = 0;
  for (const t of claimTokens) if (wTokens.has(t)) hit++;
  return hit / claimTokens.size;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na > 0 && nb > 0 ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

export interface ScoredPassage {
  text: string;
  index: number;
  lexical: number;
  semantic: number;
  combined: number;
  /** Character offset of the window in the document — evidence for the
   *  >20000-char test and the audit trail. */
  approxOffset: number;
}

/**
 * Top-N passages of a document for a claim — lexical + embedding hybrid.
 * Embedding failure degrades to lexical-only (never blocks verification).
 */
export async function topPassages(
  doc: string,
  claim: string,
  opts: { maxPassages?: number; maxChars?: number; windowEmbeddings?: number[][]; claimEmbedding?: number[] } = {},
): Promise<ScoredPassage[]> {
  const maxPassages = opts.maxPassages ?? 3;
  const maxChars = opts.maxChars ?? 1000;
  const windows = sentenceWindows(doc, maxChars);
  if (windows.length === 0) return [];
  if (windows.length <= maxPassages) {
    // short document — every window is a candidate, no retrieval needed
    return windows.map((text, index) => ({ text, index, lexical: 1, semantic: 0, combined: 1, approxOffset: doc.indexOf(text.slice(0, 60)) }));
  }

  const claimToks = new Set(tokens(claim));

  // embeddings — optional, degrades gracefully. Window embeddings should be
  // precomputed by the caller when many claims hit the same document.
  let windowEmbs = opts.windowEmbeddings;
  let claimEmb = opts.claimEmbedding;
  if (!windowEmbs || !claimEmb) {
    try {
      const { embedText } = await import('./semantic-engine');
      if (!claimEmb) claimEmb = await embedText(claim.slice(0, 1200));
      if (!windowEmbs) {
        windowEmbs = [];
        for (const w of windows) windowEmbs.push(await embedText(w.slice(0, 1200)));
      }
    } catch {
      windowEmbs = undefined;
      claimEmb = undefined;
    }
  }

  // offsets for the audit trail
  let cursor = 0;
  const scored: ScoredPassage[] = windows.map((text, index) => {
    const at = doc.indexOf(text.slice(0, 60), cursor);
    const approxOffset = at >= 0 ? at : cursor;
    cursor = Math.max(cursor, approxOffset + 1);
    const lexical = lexicalScore(claimToks, text);
    const semantic = windowEmbs && claimEmb && windowEmbs[index] ? cosine(claimEmb, windowEmbs[index]) : 0;
    // hybrid: lexical exactness dominates (verification needs the claim's
    // entities present), semantic rescues synonym-heavy passages
    const combined = lexical * 0.65 + Math.max(0, semantic) * 0.35;
    return { text, index, lexical, semantic, combined, approxOffset };
  });
  scored.sort((a, b) => b.combined - a.combined);
  return scored.slice(0, maxPassages);
}
