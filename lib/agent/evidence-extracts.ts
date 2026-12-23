/**
 * Numbered verbatim evidence extracts — the single indexing source for the
 * extract-first contract (directive 2026-12-23). The analyst corpus renders
 * them as [SRC-N:Ek] and MiniCheck resolves the same references through
 * this exact function — ordering drift between the two is a correctness
 * bug, so both sides import from here.
 */

/** Extracts of one reading in citation order: claim evidence first, then
 *  result evidence, trimmed, ≥20 chars, capped at 8 — identical to the
 *  corpus rendering. Index k-1 of the returned array is extract Ek. */
export function numberedExtracts(reading: any): string[] {
  if (!reading) return [];
  return [
    ...(reading.claimEvidence ?? []),
    ...(reading.resultEvidence ?? []),
  ]
    .map((e: any) => String(e ?? '').trim())
    .filter((e: string) => e.length >= 20)
    .slice(0, 8);
}

/** Parse the first [SRC-N:Ek] or [SRC-N] reference of a claim text. */
export function parseExtractRef(text: string): { srcRef: number; extractIdx: number | null } | null {
  const m = text.match(/\[SRC-(\d+)(?::E(\d+))?\]/);
  if (!m) return null;
  return { srcRef: parseInt(m[1], 10), extractIdx: m[2] ? parseInt(m[2], 10) : null };
}

/** Expand an extract with one trailing context sentence from the full
 *  source text — the MiniCheck document is the extract (≤500 chars) plus
 *  that sentence (directive: "500 caractères max, plus une phrase de
 *  contexte"). Falls back to the bare extract when the full text is not
 *  locatable or the extract is not found in it. */
export function extractWithContext(extract: string, fullText: string | null): { document: string; offset: number } {
  const base = extract.slice(0, 500);
  if (!fullText) return { document: base, offset: -1 };
  const normalize = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const probe = normalize(extract.slice(0, 80));
  const normFull = normalize(fullText);
  const at = probe.length >= 20 ? normFull.indexOf(probe) : -1;
  if (at < 0) return { document: base, offset: -1 };
  // locate the end of the extract in normalized coordinates, then the end
  // of the following sentence — approximate but bounded
  const afterExtract = at + normalize(extract).length;
  const tail = normFull.slice(afterExtract, afterExtract + 400);
  const sentenceEnd = tail.search(/[.!?]\s/);
  const contextLen = sentenceEnd >= 0 ? sentenceEnd + 1 : 0;
  // map back onto the raw full text is fiddly with normalization offsets —
  // the normalized text is position-preserving except whitespace collapse,
  // so slice the normalized form itself: MiniCheck cares about content,
  // not original spacing
  return { document: normFull.slice(at, at + normalize(base).length + contextLen).slice(0, 700), offset: at };
}
