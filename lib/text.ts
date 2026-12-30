
export function clamp(s: string, n = 4000) { return !s ? "" : (s.length > n ? s.slice(0, n - 1) + "…" : s); }
/**
 * OpenAlex gives an abstract as word -> positions. The text exists only once
 * every word is back at every one of its positions: listing the words once
 * drops the repeated ones, negations included.
 */
export function invertedIndexToText(inv?: Record<string, number[]> | null): string | null {
  if (!inv) return null;
  const words: string[] = [];
  for (const [word, positions] of Object.entries(inv)) for (const p of positions) words[p] = word;
  return words.filter(w => w !== undefined).join(' ') || null;
}

/**
 * Rows ingested before 2026-12-30 hold each word once. Fifty words of real
 * prose always repeat some ("the", "of"): no repeat at all means a damaged text.
 */
export function isWordListAbstract(text: string | null | undefined): boolean {
  const words = (text ?? '').split(/\s+/).filter(Boolean);
  return words.length >= 50 && new Set(words).size === words.length;
}
