/**
 * ATOMIC-FACT GATE (directive 2026-12-21) — sentence-level citation contract.
 *
 * One citation = one atomic fact. The deterministic half of the contract:
 * ANY sentence carrying empirical weight — a number, a date, an attribution
 * ("according to" / "selon" / "d'après" / "montre que" / "shows that"), or a
 * named study/report — MUST carry a citation inside the sentence itself.
 * Analysis sentences (NomosX interpretation) carry no citation and no such
 * markers by design; a marker without a citation is an unsourced empirical
 * claim, and the publication gate fails on it.
 */

import type { StyleViolation } from './style-gates';

const ATOMIC_NUMBER = /\d+\.?\d*\s*%|\b\d+\.\d{2,}\b|\b[1-9]\d{3,}\b|\b(?:19|20)\d{2}\b/;
const ATOMIC_DATE = /\b(?:January|February|March|April|May|June|July|August|September|October|November|December|janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)\s+\d{1,2}|\b(?:19|20)\d{2}\b/i;
const ATOMIC_ATTRIBUTION = /\baccording to\b|\bselon\b|\bd'après\b|\bmontre que\b|\bshows? that\b|\bfound that\b|\bestimates? that\b|\breports? that\b|\brapport(?:e|ent)? que\b|\bestime que\b/i;
const ATOMIC_STUDY = /\bstudy\b|\bstudies\b|\bétude\b|\bworking paper\b|\bdataset\b/i;
const DATED_EVENT_VERB = /\b(?:signed|launched|established|invasion|attack|agreement|accord|signé|lancé|établi|attaque|entré en vigueur|announced|déclaré)\b/i;

/** NomosX-analysis framings — a sentence opening with these is the
 *  institute's own interpretation layer; empirical markers inside it are
 *  restatements of already-cited facts, not new unsourced claims. */
const ANALYSIS_FRAME = /^(?:nomosx analysis|the evidence indicates|this suggests|our analysis|the central finding|notre analyse|les données indiquent|cela suggère)/i;

export function runAtomicFactGate(html: string): { violations: StyleViolation[]; passed: boolean } {
  const violations: StyleViolation[] = [];

  // Same normalization contract as runNumericalGate: citations become text
  // markers BEFORE html stripping; non-empirical sections are removed.
  let normalized = html.replace(
    /<sup class="cite"><a href="#ref-(\d+)"[^>]*>[^<]*<\/a><\/sup>/g,
    ' [SRC-$1] '
  );
  normalized = normalized.replace(/<a href="#ref-(\d+)"[^>]*>[^<]*<\/a>/g, ' [SRC-$1] ');
  normalized = normalized.replace(/<(style|script|svg)\b[^>]*>[\s\S]*?(<\/\1>|(?=<\/head>)|(?=<body\b)|$)/gi, ' ');
  let prevLen = -1;
  while (prevLen !== normalized.length) {
    prevLen = normalized.length;
    normalized = normalized.replace(/<(\w+)\b[^>]*\bdata-no-cite\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  }
  normalized = normalized.replace(/<(\w+)\b[^>]*\bdata-no-cite\b[^>]*\/>/gi, ' ');
  for (const cls of ['scenarios-block', 'prospective-framework', 'methodology-note', 'references-section', 'trajectory', 'what-to-watch']) {
    normalized = normalized.replace(new RegExp(`<section\\b[^>]*class="[^"]*${cls}[^"]*"[^>]*>[\\s\\S]*?<\\/section>`, 'gi'), ' ');
  }
  normalized = normalized.replace(/<div\b[^>]*class="brief-meta"[^>]*>[\s\S]*?<\/div>/gi, ' ');
  normalized = normalized.replace(/<div\b[^>]*class="central-rationale"[^>]*>[\s\S]*?<\/div>/gi, ' ');
  normalized = normalized.replace(/<(section|div)\b[^>]*class="[^"]*(?:nx-)?computed-(?:exhibit|evidence-base)[^"]*"[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  const text = normalized.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

  // Sentence split — terminator followed by space + capital/opening quote/citation.
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-ZÉÀ"“[])/);
  let pos = 0;
  for (const sentence of sentences) {
    const start = text.indexOf(sentence, pos);
    pos = start >= 0 ? start + sentence.length : pos;
    const s = sentence.trim();
    if (s.length < 25) continue; // headings, captions, fragments
    if (ANALYSIS_FRAME.test(s)) continue;

    if (/\[(?:SRC|E)-\d+\]/.test(s)) continue; // cited — contract satisfied

    const triggers: string[] = [];
    if (ATOMIC_NUMBER.test(s) && !/^\s*(?:in|by|since)\s+(?:19|20)\d{2}\b/.test(s)) triggers.push('number/year');
    if (ATOMIC_ATTRIBUTION.test(s)) triggers.push('attribution');
    if (ATOMIC_STUDY.test(s) && ATOMIC_ATTRIBUTION.test(s)) triggers.push('study reference');
    if (ATOMIC_DATE.test(s) && DATED_EVENT_VERB.test(s)) triggers.push('dated event');
    if (triggers.length === 0) continue;

    violations.push({
      gate: 'ATOMIC',
      pattern: triggers.join('+'),
      match: s.slice(0, 140),
      position: Math.max(0, start),
      suggestion: `Sentence carries empirical markers (${triggers.join(', ')}) without a citation — under the atomic-fact rule it must cite [SRC-N] or be reframed as NomosX analysis`,
    });
  }

  return { violations, passed: violations.length === 0 };
}
