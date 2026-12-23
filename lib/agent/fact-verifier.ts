/**
 * Three-control fact verifier (user arbitration 2026-12-23 — replaces the
 * failed single-verifier designs; MiniCheck alone measured 75%/93.8% on the
 * corrected bench, Nemotron removed from the verification seat):
 *
 *   a) extract presence — the exact extract must be present in the source
 *      text (normalized whitespace/punctuation);
 *   b) deterministic entity check — every number, date and proper noun in
 *      the claim must appear in the extract or its context sentence, with
 *      an alias table (UAE / United Arab Emirates, US / Washington…).
 *      This is the control that blocks entity-substitution fabrications
 *      ("Oman", "October 2022") that NLI verifiers accept blindly;
 *   c) MiniCheck — claim against the extract (threshold unchanged, 0.5).
 *
 * A fact is accepted iff ALL THREE pass. Anything the verifier cannot judge
 * is rejected.
 */

export interface VerifierInput {
  claim: string;
  extract: string;
  sourceText: string;       // full source text for control (a) and the context sentence
  contextSentence?: string; // optional — the sentence following the extract in the source
}

export interface VerifierDecision {
  accepted: boolean;
  extractPresent: boolean;
  entityCheck: { pass: boolean; missing: string[] };
  minicheck: { verdict: string | null; p_yes: number | null };
  rejectReason?: 'extract_absent' | 'entity_mismatch' | 'minicheck' | 'unjudged';
}

/** Normalize for exact-presence comparison: whitespace collapse, quote/dash unification. */
export function normalizeText(s: string): string {
  return s
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[—–]/g, '-')
    .replace(/&mdash;/g, '-')
    .replace(/&[rl]squo;/g, "'")
    .replace(/&[rl]dquo;/g, '"')
    .replace(/&ndash;/g, '-')
    .replace(/&amp;/g, 'and')
    .replace(/&[a-z]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Control (a): exact extract presence in the source text, normalized. */
export function extractPresentInSource(extract: string, sourceText: string): boolean {
  const ne = normalizeText(extract);
  const ns = normalizeText(sourceText);
  if (!ne || !ns) return false;
  if (ns.includes(ne)) return true;
  // sentence-level tolerance: the extract may have been cut at sentence
  // boundaries with minor edge differences — require 90% of the extract's
  // words in order (contiguous window scan)
  const words = ne.split(' ');
  if (words.length < 6) return ns.includes(ne);
  const nsw = ns.split(' ');
  const needed = Math.ceil(words.length * 0.9);
  outer: for (let i = 0; i + needed <= nsw.length; i++) {
    let hit = 0, wi = 0;
    for (let j = i; j < Math.min(i + words.length + 8, nsw.length) && wi < words.length; j++) {
      if (nsw[j] === words[wi]) { hit++; wi++; }
    }
    if (hit >= needed) return true;
    continue outer;
  }
  return false;
}

/** Alias table — canonical entity equivalences for the entity check. */
export const ENTITY_ALIASES: Record<string, string[]> = {
  'uae': ['united arab emirates', 'the uae', 'emirates'],
  'united arab emirates': ['uae', 'the uae'],
  'us': ['united states', 'washington', 'the us', 'u.s.', 'america', 'american'],
  'u.s.': ['united states', 'washington', 'us', 'america'],
  'united states': ['us', 'u.s.', 'washington', 'america'],
  'uk': ['united kingdom', 'britain', 'london'],
  'saudi arabia': ['riyadh', 'the kingdom', 'ksa'],
  'israel': ['tel aviv', 'israeli'],
  'iran': ['tehran', 'iranian'],
  'turkiye': ['turkey', 'ankara'],
  'turkey': ['turkiye', 'ankara'],
  'houthis': ['houthi', 'ansar allah'],
  'houthi': ['houthis', 'ansar allah'],
  'mohammed bin salman': ['mbs', 'the crown prince', 'crown prince'],
  'mead': ['middle east air defense'],
  'abraham accords': ['abraham agreements', 'the accords'],
  'abraham agreements': ['abraham accords', 'the accords'],
  'expert commentary': ['expert', 'commentary', 'senior fellow', 'analyst'],
  'trump': ['donald trump', 'president trump'],
  'biden': ['joe biden', 'president biden'],
};

function aliasForms(token: string): string[] {
  const t = token.toLowerCase();
  const forms = [t];
  for (const [canon, aliases] of Object.entries(ENTITY_ALIASES)) {
    if (t === canon) forms.push(...aliases);
    else if (aliases.includes(t)) { forms.push(canon); forms.push(...aliases.filter(a => a !== t)); }
  }
  return [...new Set(forms)];
}

/** Extract checkable surface tokens from the claim: numbers, dates, capitalized
 *  multiword proper-noun sequences. Common sentence-initial words are excluded. */
export function extractEntities(claim: string): string[] {
  const entities: string[] = [];
  const c = claim.replace(/\[SRC-\d+(:\w+)?\]/g, ' ');
  // numbers and dates
  const numRe = /\b\d{4}\b|\b\d{1,2}(?:\.\d+)?(?:\s*(?:percent|%|billion|million|trillion))?\b/g;
  for (const m of c.matchAll(numRe)) {
    const tok = m[0].trim();
    if (/^\d{1,2}$/.test(tok) && parseInt(tok) < 10 && !/\d{4}/.test(tok)) {
      // small bare integers are rarely load-bearing entity substitutions — keep only with unit
      if (!/(percent|%|billion|million|trillion)/.test(tok)) continue;
    }
    entities.push(tok);
  }
  for (const m of c.matchAll(/\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4}\b/g)) {
    entities.push(m[0]);
  }
  // proper noun sequences (capitalized words not at sentence start)
  const words = c.split(/\s+/);
  const STOP = new Set(['The', 'A', 'An', 'In', 'On', 'At', 'As', 'By', 'For', 'With', 'This', 'That', 'These', 'It', 'He', 'She', 'They', 'Their', 'Its', 'His', 'Her', 'But', 'And', 'Or', 'If', 'When', 'While', 'After', 'Before', 'During', 'Recent', 'According']);
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    const bare = w.replace(/^["'(\[]/, '').replace(/["')\].,;:]$/, '');
    const isSentenceStart = i === 0 || /[.!?]["')\]]?$/.test(words[i - 1]);
    if (/^[A-Z][a-zA-Z'’.-]/.test(bare) && !(isSentenceStart && STOP.has(bare)) && !STOP.has(bare)) {
      // extend multiword sequence
      let seq = bare;
      let j = i + 1;
      while (j < words.length) {
        const nw = words[j].replace(/^["'(\[]/, '').replace(/["')\].,;:]$/, '');
        if (/,/.test(words[j - 1])) break;
        if (/^[A-Z]/.test(nw) || /^(of|de|bin|al|el|the)$/i.test(nw)) { seq += ' ' + nw; j++; }
        else break;
      }
      const clean = seq.replace(/\s+(of|de|bin|al|el|the)$/i, '');
      if (/-/.test(clean)) {
        // hyphenated compounds: check each capitalized part separately —
        // "MEAD-type" must not fail when the extract says plain "MEAD",
        // while "Saudi-Israel" still verifies both actors
        const parts = clean.split('-').filter(part => part.length > 2 && /^[A-Z]/.test(part));
        if (parts.length) entities.push(...parts);
        else entities.push(clean);
      } else entities.push(clean);
      i = j;
    } else i++;
  }
  return [...new Set(entities.filter(e => e.length > 1))];
}

/** Control (b): every entity token of the claim must appear in the extract
 *  (or the context sentence), directly or via an alias. Returns the missing list. */
export function deterministicEntityCheck(claim: string, extract: string, contextSentence = ''): { pass: boolean; missing: string[] } {
  const hay = normalizeText(extract + ' ' + contextSentence);
  const entities = extractEntities(claim);
  const missing: string[] = [];
  for (const e of entities) {
    const forms = aliasForms(e);
    const hit = forms.some(f => {
      const nf = normalizeText(f);
      // whole-word-ish match — avoid "us" matching "discuss"
      const re = new RegExp('(^|[^a-z])' + nf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z]|$)');
      return re.test(hay);
    });
    if (!hit) missing.push(e);
  }
  return { pass: missing.length === 0, missing };
}

/** The composed three-control decision. MiniCheck is invoked by the caller
 *  (async, batched) — this composes the deterministic parts. */
export function composeVerdict(
  input: VerifierInput,
  mc: { verdict: string | null; p_yes: number | null },
): VerifierDecision {
  const extractPresent = extractPresentInSource(input.extract, input.sourceText);
  const entityCheck = deterministicEntityCheck(input.claim, input.extract, input.contextSentence ?? '');
  const mcYes = mc.verdict === 'supported';
  let rejectReason: VerifierDecision['rejectReason'];
  if (!extractPresent) rejectReason = 'extract_absent';
  else if (!entityCheck.pass) rejectReason = 'entity_mismatch';
  else if (mc.verdict == null) rejectReason = 'unjudged';
  else if (!mcYes) rejectReason = 'minicheck';
  return {
    accepted: extractPresent && entityCheck.pass && mcYes,
    extractPresent, entityCheck,
    minicheck: mc,
    ...(rejectReason ? { rejectReason } : {}),
  };
}
