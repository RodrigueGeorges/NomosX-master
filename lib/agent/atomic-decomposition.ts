/**
 * Atomic-fact decomposition pass (directive 2026-12-21).
 *
 * Measured reality: the analyst understands the atomic-fact instruction but
 * does not hold it at execution — 21% of cited sentences in the v13 live
 * replay still bundle multiple facts under one citation, and MiniCheck
 * (strict passage entailment) rates only 32.5% of cited sentences supported.
 * This pass rewrites every cited sentence into atomic facts — one verifiable
 * proposition each, carrying its own [SRC-N] citation — WITHOUT adding
 * information. Interpretive fragments lose the citation and become explicit
 * NomosX analysis sentences.
 *
 * Producer-family work (it writes the artifact, it does not verify it) —
 * runs on the pinned producer.
 */

export interface AtomicFact {
  text: string;
  srcRef: number;
}

export interface DecomposedSentence {
  original: string;
  facts: AtomicFact[];
  /** Interpretive fragments rewritten as uncited analysis (may be empty). */
  analysisFragments: string[];
}

export interface DecompositionResult {
  sentences: DecomposedSentence[];
  totalFacts: number;
  costUsd?: number;
}

const DECOMPOSE_SYSTEM = `You are a precision editor enforcing the atomic-fact citation rule.

RULE: one citation = ONE atomic verifiable fact. A sentence citing a source must state exactly one proposition that a verifier could confirm or refute against that source's text.

You will receive cited sentences from an analytical artifact. For EACH one:
1. Decompose it into atomic facts — each a single verifiable proposition, each carrying the [SRC-N] citation of the source the fact was attributed to in the original.
2. NO new information: every atomic fact must be literally entailed by the original sentence. Do not add dates, numbers, names, causal links, or precision the original did not state.
3. Interpretive or evaluative fragments (mechanisms, significance, likelihood judgments) are NOT facts: strip their citations and rewrite them as analysis fragments attributed to NomosX.
4. If the original is already a single atomic fact, return it unchanged.
5. Preserve every citation tag EXACTLY as attributed — never move a fact to a different source number. Citations may carry a verbatim-extract suffix [SRC-N:Ek]: the suffix is part of the citation and MUST be preserved verbatim on the atomic fact it belonged to — dropping it makes the fact unverifiable.

OUTPUT — strict JSON, nothing else:
{"items":[{"original":"<the input sentence>","facts":[{"text":"<atomic fact with its exact citation tag, e.g. [SRC-N] or [SRC-N:Ek]>","srcRef":<N>}],"analysisFragments":["<uncited analysis text>"]}]}`;

/**
 * Decompose a batch of cited sentences. Producer-pinned LLM call.
 */
export async function decomposeCitedSentences(
  sentences: string[],
  opts: { label?: string } = {},
): Promise<DecompositionResult> {
  const label = opts.label ?? '[atomic-decomposition]';
  const { callLLM } = await import('../llm/unified-llm');
  const results: DecomposedSentence[] = [];
  let totalFacts = 0;

  // Batches of 8 — bounded output size, bounded cost, retryable units.
  // Failure semantics (directive 2026-12-23): one retry, then the citation is
  // REMOVED — the sentence survives as uncited analysis. "Originals kept"
  // let unverifiable bundled prose sail through verification-decorated.
  const BATCH = 8;
  const stripToAnalysis = (s: string) => {
    const m = s.match(/\[SRC-(\d+)/);
    results.push({
      original: s,
      facts: [],
      analysisFragments: [s.replace(/\[SRC-\d+(?::E\d+)?\]/g, '').trim()],
    });
    void m;
  };
  const attempt = async (batch: string[]): Promise<any> => {
    const userMsg = batch.map((s, k) => `[${k + 1}] ${s}`).join('\n');
    const r = await callLLM({
      task: 'analyst_brief', // producer-family editorial work — pinned glm, never a judge seat
      jsonMode: true,
      maxTokens: 4000,
      temperature: 0.1,
      messages: [
        { role: 'system', content: DECOMPOSE_SYSTEM },
        { role: 'user', content: `Decompose these ${batch.length} cited sentences. Return items in order.

${userMsg}` },
      ],
    });
    return JSON.parse(r.content);
  };
  for (let i = 0; i < sentences.length; i += BATCH) {
    const batch = sentences.slice(i, i + BATCH);
    let parsed: any = null;
    for (let tryN = 0; tryN < 2 && parsed === null; tryN++) {
      try {
        parsed = await attempt(batch);
      } catch (err) {
        console.warn(`${label} batch ${Math.floor(i / BATCH) + 1} attempt ${tryN + 1} failed: ${String(err).slice(0, 100)}`);
      }
    }
    if (parsed === null) {
      // both attempts failed — citations withdrawn, sentences become analysis
      console.warn(`${label} batch ${Math.floor(i / BATCH) + 1}: citations withdrawn after retry`);
      for (const s of batch) stripToAnalysis(s);
      continue;
    }
    const items: any[] = Array.isArray(parsed?.items) ? parsed.items : [];
    for (let k = 0; k < batch.length; k++) {
      const item = items[k];
      if (!item || !Array.isArray(item.facts) || item.facts.length === 0) {
        // no decomposition returned for this sentence — citation withdrawn
        stripToAnalysis(batch[k]);
        continue;
      }
      const facts: AtomicFact[] = item.facts
        .filter((f: any) => typeof f?.text === 'string' && f.text.trim().length >= 10)
        .map((f: any) => ({
          text: f.text.trim(),
          srcRef: typeof f.srcRef === 'number' ? f.srcRef : parseInt((f.text.match(/\[SRC-(\d+)/) ?? [])[1] ?? '0', 10),
        }));
      if (!facts.length) {
        stripToAnalysis(batch[k]);
        continue;
      }
      results.push({
        original: batch[k],
        facts,
        analysisFragments: Array.isArray(item.analysisFragments) ? item.analysisFragments.filter((a: any) => typeof a === 'string') : [],
      });
      totalFacts += facts.length;
    }
  }
  console.log(`${label} ${sentences.length} cited sentences → ${totalFacts} atomic facts`);
  return { sentences: results, totalFacts };
}

/**
 * Apply decomposition to an analyst output object IN PLACE: every cited
 * sentence in every string field is replaced by its atomic facts (each with
 * its own [SRC-N]); interpretive fragments follow as uncited NomosX-analysis
 * sentences. Deterministic textual substitution — the same original sentence
 * is replaced identically everywhere it appears.
 *
 * Returns counts for stats; never throws — a decomposition failure leaves
 * the artifact unchanged (the atomic-fact gate and MiniCheck still judge it).
 */
export async function applyAtomicDecomposition(
  analysis: any,
  opts: { label?: string } = {},
): Promise<{ citedSentences: number; atomicFacts: number; replaced: number; failed: boolean }> {
  const label = opts.label ?? '[atomic-decomposition]';
  try {
    // 1. collect unique cited sentences across the whole artifact
    const unique = new Map<string, number>();
    const walkCollect = (obj: any) => {
      if (typeof obj === 'string') {
        for (const s of obj.split(/(?<=[.!?])\s+/)) {
          const t = s.trim();
          if (t.length >= 25 && /\[SRC-\d+(?::E\d+)?\]/.test(t)) unique.set(t, (unique.get(t) ?? 0) + 1);
        }
      } else if (Array.isArray(obj)) obj.forEach(walkCollect);
      else if (obj && typeof obj === 'object') Object.values(obj).forEach(walkCollect);
    };
    walkCollect(analysis);
    const sentences = [...unique.keys()];
    if (sentences.length === 0) return { citedSentences: 0, atomicFacts: 0, replaced: 0, failed: false };

    // 2. decompose (bounded producer spend)
    const dec = await decomposeCitedSentences(sentences, { label });
    const replacementByOriginal = new Map<string, string>();
    for (const d of dec.sentences) {
      // Facts are standalone sentences: join with '. ' and guarantee terminal
      // punctuation — a space join re-merges the atomized facts into run-on
      // bundles the verifier correctly rejects as unverifiable (measured
      // 2026-12-23: verbatim extract-aligned facts failing at 92% purely from
      // the join).
      const asSentence = (t: string) => {
        const s = t.trim();
        return /[.!?]["'»)]?$/.test(s) ? s : s + '.';
      };
      const factsText = d.facts.map(f => {
        // guarantee the citation tag is present exactly once per fact
        const hasTag = /\[SRC-\d+(?::E\d+)?\]/.test(f.text);
        return asSentence(hasTag ? f.text : `${f.text} [SRC-${f.srcRef}]`);
      }).join(' ');
      const analysisText = d.analysisFragments.length
        ? ' ' + d.analysisFragments.map(a => {
            const clean = a.replace(/\[SRC-\d+(?::E\d+)?\]/g, '').replace(/^NomosX analysis:\s*/i, '').trim();
            return asSentence(`NomosX analysis: ${clean}`);
          }).join(' ')
        : '';
      replacementByOriginal.set(d.original, (factsText + analysisText).trim());
    }

    // 3. substitute inside every string field
    let replaced = 0;
    const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rewrite = (obj: any): any => {
      if (typeof obj === 'string') {
        let out = obj;
        for (const [original, replacement] of replacementByOriginal) {
          if (out.includes(original)) {
            out = out.replace(new RegExp(escapeRe(original), 'g'), replacement);
            replaced++;
          }
        }
        return out;
      }
      if (Array.isArray(obj)) return obj.map(rewrite);
      if (obj && typeof obj === 'object') {
        const copy: any = {};
        for (const [k, v] of Object.entries(obj)) copy[k] = rewrite(v);
        return copy;
      }
      return obj;
    };
    const rewritten = rewrite(analysis);
    // in-place key copy — the caller holds the original reference
    for (const k of Object.keys(analysis)) delete analysis[k];
    Object.assign(analysis, rewritten);
    console.log(`${label} in-place: ${sentences.length} cited sentences → ${dec.totalFacts} atomic facts (${replaced} field replacements)`);
    return { citedSentences: sentences.length, atomicFacts: dec.totalFacts, replaced, failed: false };
  } catch (err) {
    console.warn(`${label} failed (non-blocking — originals kept):`, String(err).slice(0, 150));
    return { citedSentences: 0, atomicFacts: 0, replaced: 0, failed: true };
  }
}
