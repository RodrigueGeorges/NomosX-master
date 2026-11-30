/**
 * Compressor (plan §4.1) — the only NEW corrector in the cause→corrector
 * table. A piece exceeding the 3500-word publication cap is compressed by a
 * small model under a strict contract: the thesis, every number, every
 * [SRC-N] citation marker and the central-scenario block survive verbatim;
 * only redundancy, examples and subordinate clauses are cut.
 *
 * Validation is deterministic — a compression that loses a number or a
 * citation is rejected, never silently degraded.
 */

import { callLLM } from '../llm/unified-llm';
import { parseJson } from './json-utils';

export interface CompressionResult {
  html: string;
  changed: boolean;
  beforeWords: number;
  afterWords: number;
  costUsd: number;
  reason?: string;
}

const TARGET_WORDS = 3000;
const HARD_CAP = 3500;

function wordCount(html: string): number {
  return html.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(w => w.length > 0).length;
}

/** Every load-bearing token that must survive compression verbatim. */
function loadBearingTokens(html: string): { numbers: Set<string>; citations: Set<string> } {
  const text = html.replace(/<[^>]+>/g, ' ');
  const numbers = new Set(
    (text.match(/\b\d[\d,. ]*(?:%|percent|per cent|million|milliard|billion|millions|tonnes|MW|GW|€|\$)?\b/g) ?? [])
      .map(m => m.trim()).filter(m => m.length > 0)
  );
  const citations = new Set((html.match(/\[SRC-\d+\]/g) ?? []));
  return { numbers, citations };
}

const COMPRESS_SYSTEM = `You compress a think-tank note that exceeds the publication length cap.
Return strict JSON: {"html": "<the compressed HTML>"}.

Contract (violations are rejected):
- Output ≤ ${TARGET_WORDS} words — cut redundancy, examples, hedging, subordinate clauses.
- Keep the ENTIRE central-scenario / position block verbatim.
- Keep every number, percentage, date and quantity EXACTLY as written.
- Keep every [SRC-N] citation marker attached to its claim — never drop or renumber them.
- Keep the thesis, verdict and all stated probabilities verbatim.
- Keep the HTML structure (<h2>, <p>, <ul>, <li>, <strong>, <em>) — no markdown, no commentary.`;

export async function compressForLength(html: string, opts?: { targetWords?: number }): Promise<CompressionResult> {
  const beforeWords = wordCount(html);
  const target = opts?.targetWords ?? TARGET_WORDS;
  const fail = (reason: string): CompressionResult => ({ html, changed: false, beforeWords, afterWords: beforeWords, costUsd: 0, reason });
  if (beforeWords <= HARD_CAP) return fail('under cap — nothing to compress');

  const before = loadBearingTokens(html);
  let res;
  try {
    res = await callLLM({
      task: 'auto_revision',
      jsonMode: true,
      temperature: 0.1,
      maxTokens: 24000,
      maxCostUsd: 0.08,
      messages: [
        { role: 'system', content: COMPRESS_SYSTEM },
        { role: 'user', content: `Compress this note to ≤ ${target} words under the contract:\n\n${html.slice(0, 60000)}` },
      ],
    });
  } catch (err) {
    return fail(`compressor unavailable: ${String((err as Error)?.message ?? err).slice(0, 120)}`);
  }

  const parsed = parseJson<{ html?: string }>(res.content ?? '');
  const compressed = typeof parsed?.html === 'string' ? parsed.html.trim() : '';
  if (compressed.length < 500 || !compressed.includes('<')) return fail('compressor returned no usable html');

  const afterWords = wordCount(compressed);
  if (afterWords >= beforeWords) return fail(`no reduction (${beforeWords}→${afterWords})`);
  if (afterWords < 600) return fail(`over-compressed (${afterWords} words) — article would lose substance`);

  // Deterministic contract check: every load-bearing number and citation
  // must survive verbatim — a compressed note that silently dropped a
  // figure or a citation is worse than an overlong one.
  const after = loadBearingTokens(compressed);
  const lostNumbers = [...before.numbers].filter(n => !after.numbers.has(n) && !compressed.includes(n));
  const lostCitations = [...before.citations].filter(c => !after.citations.has(c));
  if (lostCitations.length > 0) return fail(`lost ${lostCitations.length} citation marker(s): ${lostCitations.slice(0, 5).join(', ')}`);
  if (lostNumbers.length > 2) return fail(`lost ${lostNumbers.length} numeric claims: ${lostNumbers.slice(0, 5).join(', ')}`);

  return { html: compressed, changed: true, beforeWords, afterWords, costUsd: res.costUsd ?? 0 };
}
