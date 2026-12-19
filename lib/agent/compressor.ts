/**
 * Compressor (plan §4.1) — the only NEW corrector in the cause→corrector
 * table. A piece exceeding the 3500-word publication cap is compressed by a
 * small model under a strict contract: the thesis, critical numbers,
 * citations and the central-scenario block survive; only redundancy,
 * examples and subordinate clauses are cut.
 *
 * Validation is deterministic — a compression that invents/alters a number,
 * loses a critical figure or drops a cited source is rejected, never silently
 * degraded. Non-editorial apparatus (head/CSS, bibliography, evidence
 * appendices) is masked before the LLM call and restored verbatim afterwards:
 * the live run showed CSS rgba() values and HTML entities being miscounted as
 * “numeric claims”, while the 60k input slice hid half the artifact from the
 * compressor and made the old every-number contract impossible by construction.
 */

import { callLLM } from '../llm/unified-llm';
import { parseJson } from './json-utils';
import { countEditorialWordsHtml } from './inquiry-funnel-utils';

export interface CompressionResult {
  html: string;
  changed: boolean;
  beforeWords: number;
  afterWords: number;
  costUsd: number;
  reason?: string;
}

// Target below the hard cap but above the fixed decision-layer floor. The
// immutable central scenario + verdict + watch/recommendations shell already
// consumes well over half of a 2600-word target, so asking for 2600 made the
// live compressor either ignore the budget or delete decision content. The
// section-wise rewrite still overshoots its allocated budget by ~40% on
// DeepSeek Flash (live: 1600 allocated → 2268 returned), so 2800 is the
// request that lands under the 3500 hard cap without flattening the note.
const TARGET_WORDS = 2800;
const HARD_CAP = 3500;
const APPARATUS_CLASS_PATTERN = 'references-section|nx-computed-exhibit|nx-quant-section|nx-adversarial-review|colophon';
const CRITICAL_CITATION_CLASS_PATTERN = 'central-scenario|nx-block verdict|nx-block anchoring|what-to-watch|nx-block recommendations';
// Numeric protection is narrower than citation protection: compression may
// consolidate recommendation horizons and monitoring cadences, but it may not
// move the central call, the verdict probability/date, or anchoring evidence.
const CRITICAL_NUMERIC_CLASS_PATTERN = 'central-scenario|nx-block verdict|nx-block anchoring';
const REQUIRED_SECTION_CLASSES = [
  'actor-map',
  'verdict',
  'anchoring',
  'causal-chain',
  'evidence-assessment',
  'central-scenario',
  'rejected-alternatives',
  'what-to-watch',
  'recommendations',
  'objections',
];

interface PreservedSegment {
  token: string;
  html: string;
}

function preservedToken(index: number): string {
  // Custom void-looking tag: valid enough HTML for the model to copy, and the
  // hyphenated tag name is required for a custom element-like token.
  return `<nx-preserve-${index}></nx-preserve-${index}>`;
}

function maskAppendixSections(html: string, segments: PreservedSegment[]): string {
  const re = new RegExp(
    `<section\\b[^>]*class=(["'])[^"']*(?:${APPARATUS_CLASS_PATTERN})[^"']*\\1[^>]*>[\\s\\S]*?<\\/section\\s*>`,
    'gi',
  );
  return html.replace(re, (match) => {
    const token = preservedToken(segments.length);
    segments.push({ token, html: match });
    return token;
  });
}

/** Replace immutable document apparatus with placeholders the LLM must copy. */
function maskPreservedSegments(html: string): { masked: string; segments: PreservedSegment[] } {
  const segments: PreservedSegment[] = [];
  const preserve = (match: string): string => {
    const token = preservedToken(segments.length);
    segments.push({ token, html: match });
    return token;
  };

  // The head carries title/meta/CSS and no editorial prose. Masking it is what
  // prevents stylesheet rgba()/hex values from entering numeric validation.
  let masked = html.replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, preserve);
  masked = masked.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, preserve);
  masked = maskAppendixSections(masked, segments);
  return { masked, segments };
}

function restorePreservedSegments(
  compressed: string,
  segments: PreservedSegment[],
): { html?: string; error?: string } {
  // Section-wise compression never moves the document shell: placeholders are
  // still exactly where the renderer put them. Restore in place rather than
  // appending appendices after the footer.
  let restored = compressed;
  for (const segment of segments) {
    if (!restored.includes(segment.token)) {
      return { error: `preserved placeholder missing: ${segment.token}` };
    }
    restored = restored.replace(segment.token, () => segment.html);
  }
  return { html: restored };
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function stripCitationMarkup(html: string): string {
  return html
    .replace(/<sup\b[^>]*class=(["'])[^"']*cite[^"']*\1[^>]*>[\s\S]*?<\/sup\s*>/gi, ' ')
    .replace(/\[(?:SRC|E)-\d+\]/g, ' ');
}

function visibleTextWithoutCitations(html: string): string {
  return decodeEntities(
    stripCitationMarkup(html)
      .replace(/<(style|script|head)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  ).replace(/\s+/g, ' ').trim();
}

function canonicalBlockText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(style|script|head)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  ).replace(/\s+/g, ' ').trim();
}

/** Leaf sections carrying the analytical elements compression must not rewrite. */
function extractLeafSections(html: string, classPattern: string): string {
  const re = new RegExp(
    `<section\\b[^>]*class=(["'])[^"']*(?:${classPattern})[^"']*\\1[^>]*>[\\s\\S]*?<\\/section\\s*>`,
    'gi',
  );
  return html.match(re)?.join('\n') ?? '';
}

function sectionClassTokens(html: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of html.matchAll(/<section\b[^>]*class=(["'])([^"']+)\1/gi)) {
    for (const token of match[2].split(/\s+/)) tokens.add(token);
  }
  return tokens;
}

interface EditableSection {
  id: string;
  className: string;
  html: string;
  words: number;
}

/** Leaf nx-block sections are the units a section-wise compressor can rewrite
 *  without ever copying the document shell or the immutable central block. */
function extractEditableSections(html: string): EditableSection[] {
  const re = /<section\b[^>]*class=(["'])([^"']*\bnx-block\b[^"']*)\1[^>]*>[\s\S]*?<\/section\s*>/gi;
  const sections: EditableSection[] = [];
  let index = 0;
  for (const match of html.matchAll(re)) {
    sections.push({
      id: `s${index++}`,
      className: match[2],
      html: match[0],
      words: countEditorialWordsHtml(match[0]),
    });
  }
  return sections;
}

function normalizeSectionReplacement(section: EditableSection, replacement: string): string | null {
  let out = replacement.trim();
  if (out.length < 20) return null;
  const open = section.html.match(/^<section\b[^>]*>/i)?.[0];
  if (!open) return null;
  if (!/<section\b/i.test(out)) {
    out = `${open}${out}</section>`;
  }
  // The outer class contract is structural: gate diagnostics, renderer tests
  // and the required-section validation all consume these tokens.
  const replacementOpen = out.match(/<section\b[^>]*class=(["'])([^"']+)\1[^>]*>/i);
  const replacementTokens = new Set((replacementOpen?.[2] ?? '').split(/\s+/).filter(Boolean));
  const missing = section.className.split(/\s+/).filter(Boolean).filter(token => !replacementTokens.has(token));
  return missing.length === 0 ? out : null;
}

/** Duplication-heavy prospective scaffolding must compress harder than
 *  decision-grade evidence, monitoring or recommendations. */
function compressionWeight(className: string): number {
  const tokens = className.split(/\s+/);
  if (tokens.includes('prospective-framework') || tokens.includes('scenarios-block')) return 0.35;
  if (tokens.includes('in-brief')) return 0.55;
  if (tokens.includes('rejected-alternatives')) return 0.6;
  if (tokens.includes('evidence-assessment')) return 0.75;
  if (tokens.includes('anchoring') || tokens.includes('causal-chain')) return 0.8;
  if (tokens.includes('what-to-watch') || tokens.includes('recommendations')) return 0.9;
  return 0.7;
}

function allocateSectionBudgets(sections: EditableSection[], totalBudget: number): Map<string, number> {
  const weighted = sections.map(section => ({
    section,
    units: section.words * compressionWeight(section.className),
  }));
  const totalUnits = weighted.reduce((sum, item) => sum + item.units, 0);
  const budgets = new Map<string, number>();
  for (const item of weighted) {
    const proportional = totalUnits > 0 ? Math.floor((item.units / totalUnits) * totalBudget) : totalBudget;
    budgets.set(item.section.id, Math.max(40, Math.min(item.section.words, proportional)));
  }
  return budgets;
}

function replaceSectionOnce(html: string, section: EditableSection, replacement: string): { html?: string; error?: string } {
  const occurrences = html.split(section.html).length - 1;
  if (occurrences !== 1) return { error: `section ${section.id} matched ${occurrences} times` };
  return { html: html.replace(section.html, () => replacement) };
}

function extractCitationIds(html: string): Set<string> {
  const citations = new Set<string>();
  for (const match of html.matchAll(/\[(SRC|E)-(\d+)\]/g)) {
    citations.add(`${match[1].toUpperCase()}-${match[2]}`);
  }
  const supRe = /<sup\b[^>]*class=(["'])[^"']*cite[^"']*\1[^>]*>([\s\S]*?)<\/sup\s*>/gi;
  for (const match of html.matchAll(supRe)) {
    const body = match[2];
    const refs = [...body.matchAll(/#ref-(\d+)/g)].map(m => m[1]);
    if (refs.length > 0) {
      for (const ref of refs) citations.add(`ref-${ref}`);
    } else {
      const text = decodeEntities(body.replace(/<[^>]+>/g, ' '));
      const numeric = text.match(/\d+/);
      if (numeric) citations.add(`ref-${numeric[0]}`);
    }
  }
  return citations;
}

/**
 * One spelling per figure, so a reformatted number is not read as invented:
 * "12 %", "12.0%" and "12 per cent" are all "12%"; "1,200" is "1200".
 */
export function canonicalNumber(raw: string): string {
  return raw.trim()
    .replace(/\s*(?:percent|per cent)$/i, '%')
    .replace(/\s+%$/, '%')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/\.0+(?=%|\s|$)/, '')
    .replace(/\s+(million|milliard|billion|millions|tonnes|MW|GW)$/i, ' $1');
}

/** Numbers are content figures, never citation ordinals, CSS or HTML entities. */
function loadBearingTokens(html: string): { numbers: Set<string>; citations: Set<string> } {
  const text = visibleTextWithoutCitations(html);
  const numberRe = /\b(?:\d{4}-\d{1,2}-\d{1,2}|\d+(?:,\d{3})*(?:\.\d+)?(?:\s?(?:%|percent|per cent|million|milliard|billion|millions|tonnes|MW|GW|€|\$))?)/gi;
  const numbers = new Set(
    (text.match(numberRe) ?? [])
      .map(canonicalNumber)
      // Bare one-digit integers are usually enumeration/table ordinals, not
      // evidentiary quantities; requiring them makes compression fail on row
      // numbering rather than substance. Unit-bearing or multi-digit figures
      // remain protected.
      .filter(m => m.length > 0 && !/^\d$/.test(m))
  );
  return { numbers, citations: extractCitationIds(html) };
}

const COMPRESS_SYSTEM = `You compress the verbose sections of a think-tank note that exceeds the publication length cap.
Return strict JSON: {"sections": {"s0": "<compressed INNER html only>", "s1": "..."}}.

You receive only editable sections. Fixed apparatus, the central-scenario block, the verdict, headings and short decision blocks are reassembled by the system — do not recreate or mention them.

Contract (violations are rejected):
- Each section has its own hard word budget in the user payload. Respect every per-section budget; their sum is the total budget. Copying the input or merely editing sentences is failure.
- Return every requested section id. Values must be the section's INNER HTML only — no outer <section> wrapper unless unavoidable. The system restores the original wrapper and class attribute exactly.
- Never invent or alter a number, percentage, date or quantity. You may DROP a secondary numeric example only when you drop its whole redundant claim; critical figures in anchoring evidence must survive exactly.
- When you cut a redundant claim, its citations may leave with it. Never renumber citations. Keep citations attached to claims you retain; overall, the reassembled note must retain citations to at least 80% of the distinct cited sources. Citation markers are <sup class="cite"><a href="#ref-N"...>N</a></sup> or [SRC-N].
- Compress by synthesis, not copying. If a section mostly duplicates another section, reduce it to its non-duplicative residue instead of restating it.
- Keep valid HTML structure (<p>, <ul>, <li>, <strong>, <em>, tables where needed) — no markdown, no commentary.`;

export async function compressForLength(html: string, opts?: { targetWords?: number; capWords?: number }): Promise<CompressionResult> {
  const beforeWords = countEditorialWordsHtml(html);
  // The gate's density cap (110 words per cited claim, 3 500-9 000) replaces the
  // fixed 3 500 cap; the target keeps the same ~9 % safety margin under it.
  const cap = opts?.capWords ?? HARD_CAP;
  const target = opts?.targetWords ?? (opts?.capWords ? Math.round(cap * 0.91) : TARGET_WORDS);
  const fail = (reason: string, costUsd = 0): CompressionResult => ({
    html,
    changed: false,
    beforeWords,
    afterWords: beforeWords,
    costUsd,
    reason,
  });
  if (beforeWords <= cap) return fail('under cap — nothing to compress');

  const { masked, segments } = maskPreservedSegments(html);
  const before = loadBearingTokens(masked);
  const criticalCitationHtml = extractLeafSections(masked, CRITICAL_CITATION_CLASS_PATTERN);
  const criticalNumericHtml = extractLeafSections(masked, CRITICAL_NUMERIC_CLASS_PATTERN);
  const criticalNumbers = loadBearingTokens(criticalNumericHtml).numbers;
  const criticalCitations = loadBearingTokens(criticalCitationHtml).citations;
  const centralBefore = canonicalBlockText(extractLeafSections(masked, 'central-scenario'));

  const editableSections = extractEditableSections(masked);
  const fixedClasses = new Set([
    'central-scenario',
    'verdict',
    'detected-subject-block',
    'dedicated-team-block',
    'scenario-table-wrap',
    'actor-map',
    'methodology-note',
    'nx-adversarial-review',
    'colophon',
  ]);
  const verboseClasses = new Set(['in-brief', 'prospective-framework', 'scenarios-block', 'evidence-assessment']);
  const candidates = editableSections.filter(section => {
    const tokens = section.className.split(/\s+/).filter(Boolean);
    if (tokens.some(token => fixedClasses.has(token))) return false;
    return section.words >= 120 || tokens.some(token => verboseClasses.has(token));
  });
  if (candidates.length === 0) return fail('no compressible editorial sections found');

  const candidateWords = candidates.reduce((sum, section) => sum + section.words, 0);
  const fixedWords = Math.max(0, beforeWords - candidateWords);
  const budgetWords = Math.max(500, target - fixedWords);
  if (budgetWords >= candidateWords) {
    return fail(`fixed editorial layer already leaves no compression budget (fixed ${fixedWords}, candidates ${candidateWords})`);
  }

  const sectionBudgets = allocateSectionBudgets(candidates, budgetWords);
  const sectionPayload = candidates.map(section =>
    `SECTION ${section.id} class="${section.className}" original_words=${section.words} word_budget=${sectionBudgets.get(section.id)}\n${section.html}\nEND ${section.id}`
  ).join('\n\n');

  let res;
  try {
    res = await callLLM({
      task: 'auto_revision',
      // v13 regime: deepseek revoked — task assignment governs (glm JSON tier)

      jsonMode: true,
      temperature: 0.1,
      // Section-wise compression spends output tokens only on replacement
      // prose. Whole-document compression either copied the note verbatim at
      // 17k tokens or truncated away the decision layer at 10k.
      maxTokens: 9000,
      maxCostUsd: 0.08,
      // Compression runs in the repair tail; it must never consume the whole
      // reserve while a provider connection hangs. Three minutes is ample for
      // a ≤9k-token deterministic rewrite.
      timeoutMs: 180_000,
      messages: [
        { role: 'system', content: COMPRESS_SYSTEM },
        {
          role: 'user',
          content: `TOTAL WORD BUDGET across returned sections: ≤ ${budgetWords} words, allocated per section below. The fixed unreceived layer already uses about ${fixedWords} words; the final note must stay ≤ ${target} words of editorial prose. Compress the following ${candidates.length} sections as one cross-deduplicated rewrite and return every id. This is a rewrite task: synthesize the surviving claims in new shorter prose. Do not copy paragraphs, do not preserve examples merely because they are interesting, and do not spend the budget restating framework labels already present in the matrix.\n\n${sectionPayload}`,
        },
      ],
    });
  } catch (err) {
    return fail(`compressor unavailable: ${String((err as Error)?.message ?? err).slice(0, 120)}`);
  }
  const costUsd = res.costUsd ?? 0;

  const parsed = parseJson<{ sections?: Record<string, string> }>(res.content ?? '');
  let compressedMasked = masked;
  let replacedCount = 0;
  const invalidSections: string[] = [];
  for (const section of candidates) {
    const raw = parsed?.sections?.[section.id];
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      invalidSections.push(`${section.id}:missing`);
      continue;
    }
    const normalized = normalizeSectionReplacement(section, raw);
    if (!normalized) {
      invalidSections.push(`${section.id}:invalid`);
      continue;
    }
    const replaced = replaceSectionOnce(compressedMasked, section, normalized);
    if (!replaced.html) {
      invalidSections.push(`${section.id}:${replaced.error ?? 'replace failed'}`);
      continue;
    }
    compressedMasked = replaced.html;
    replacedCount++;
  }
  if (replacedCount === 0) {
    return fail(`compressor returned no usable section replacements (${invalidSections.slice(0, 4).join(', ')})`, costUsd);
  }

  const restored = restorePreservedSegments(compressedMasked, segments);
  if (!restored.html) return fail(restored.error ?? 'preserved blocks not restored', costUsd);
  const compressed = restored.html;

  const afterWords = countEditorialWordsHtml(compressed);
  if (afterWords >= beforeWords) return fail(`no reduction (${beforeWords}→${afterWords})`, costUsd);
  if (afterWords > cap) return fail(`still over cap (${beforeWords}→${afterWords}; cap ${cap})`, costUsd);
  if (afterWords < 600) return fail(`over-compressed (${afterWords} words) — article would lose substance`, costUsd);

  // Deterministic contract check on the masked compression (restored appendices
  // are verbatim by construction and must not pollute numeric validation).
  const beforeClasses = sectionClassTokens(masked);
  const afterClasses = sectionClassTokens(compressedMasked);
  const missingSections = REQUIRED_SECTION_CLASSES.filter(cls => beforeClasses.has(cls) && !afterClasses.has(cls));
  if (missingSections.length > 0) {
    return fail(`lost required editorial section(s): ${missingSections.join(', ')}`, costUsd);
  }
  const after = loadBearingTokens(compressedMasked);
  const lostCriticalCitations = [...criticalCitations].filter(c => !after.citations.has(c));
  const retainedSources = [...before.citations].filter(c => after.citations.has(c)).length;
  const sourceRetention = before.citations.size > 0 ? retainedSources / before.citations.size : 1;
  const inventedNumbers = [...after.numbers].filter(n => !before.numbers.has(n));
  const lostCriticalNumbers = [...criticalNumbers].filter(n => !after.numbers.has(n));

  if (lostCriticalCitations.length > 0) {
    return fail(`lost critical citation(s): ${lostCriticalCitations.slice(0, 5).join(', ')}`, costUsd);
  }
  if (sourceRetention < 0.8) {
    return fail(`citation source retention ${Math.round(sourceRetention * 100)}% below 80% floor`, costUsd);
  }
  if (inventedNumbers.length > 0) {
    return fail(`invented or altered numeric claim(s): ${inventedNumbers.slice(0, 5).join(', ')}`, costUsd);
  }
  if (lostCriticalNumbers.length > 0) {
    return fail(`lost critical numeric claim(s): ${lostCriticalNumbers.slice(0, 5).join(', ')}`, costUsd);
  }

  if (centralBefore) {
    const centralAfter = canonicalBlockText(extractLeafSections(compressedMasked, 'central-scenario'));
    if (centralAfter !== centralBefore) {
      return fail('central-scenario block was rewritten', costUsd);
    }
  }

  return { html: compressed, changed: true, beforeWords, afterWords, costUsd };
}
