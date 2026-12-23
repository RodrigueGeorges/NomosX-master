/**
 * Factuality and autonomy filter (directive 2026-12-23, point 2) — runs
 * BEFORE the verifier. A sentence is rejected when it is not a verifiable
 * atomic fact:
 *
 *  Stage 1 (deterministic):
 *   - speaks of the corpus, of a source as an object, or of "the literature"
 *   - starts with an unbacked referent (this, the incident, the attack…)
 *
 *  Stage 2 (Nemotron, batch of 20): classify each survivor as
 *   fait | analyse | objectif_etude | sans_contexte — only "fait" passes.
 *
 * Tuning target on the user's 50 hand labels: ≥12/14 pas_un_fait removed,
 * ≤2/28 soutenu lost. Verifier never GLM — classification rides the pinned
 * nemotron seat like every verification-side call.
 */

export interface FactualityDecision {
  text: string;
  pass: boolean;
  reason: 'ok' | 'corpus_meta' | 'source_meta' | 'literature_meta' | 'orphan_referent' | 'llm_analyse' | 'llm_objectif' | 'llm_sans_contexte' | 'llm_unjudged';
  llmClass?: string;
}

/** Stage-1 deterministic rules — exported for testing and for the audit. */
export function deterministicFactualityCheck(text: string): FactualityDecision {
  const t = text.trim();
  // corpus meta-discourse — the sentence talks ABOUT the evidence base
  if (/\b(the|this|our)\s+corpus\b|\bcorpus\s+(documents|shows|contains|reveals|indicates)\b|\bthe\s+(evidence|sources)\s+(base|here)\b/i.test(t)) {
    return { text, pass: false, reason: 'corpus_meta' };
  }
  // source-as-object — the sentence talks about what a SOURCE says rather
  // than stating the fact ("[SRC-4] holds that…", "SRC-9 advances…")
  if (/^\s*\[?SRC-\d+\]?\s+(holds|argues|claims|advances|states|shows|documents|notes|contends)\b|\bsource\s+(holds|argues|claims|shows)\b/i.test(t)) {
    return { text, pass: false, reason: 'source_meta' };
  }
  // cross-source relational meta — "[SRC-3] and [SRC-14] contradict each other":
  // relational verbs between two source refs, never bare multi-citation (a
  // legitimate fact CAN cite two extracts for one event)
  if (/\[?SRC-\d+\]?\s+(and|vs\.?|versus)\s+\[?SRC-\d+\]?\s+\w*(contradict|conflict|disagree|diverge|agree|align)/i.test(t)
    || /\b(contradict|contradicts|contradicting)\s+(each\s+other|one\s+another)\b/i.test(t)
    || /\bis\s+reported\s+(only\s+)?as\b|\bsources\s+(disagree|diverge|conflict)\b/i.test(t)) {
    return { text, pass: false, reason: 'source_meta' };
  }
  // literature meta-discourse — attribution of interpretation to a body of
  // work instead of a verifiable event/number/attribution
  if (/\bthe literature\b|\bliterature\s+(interprets|suggests|attributes|holds|describes)\b|\bscholars\s+(argue|suggest|interpret)\b/i.test(t)) {
    return { text, pass: false, reason: 'literature_meta' };
  }
  // orphan referent — the sentence cannot be understood standalone
  if (/^(this|these|it|the incident|the attack|the event|the strike|the deal|the agreement|the move|the decision|such)\b/i.test(t)) {
    return { text, pass: false, reason: 'orphan_referent' };
  }
  return { text, pass: true, reason: 'ok' };
}


/** Nemotron classification seat with endpoint failover: openrouter first
 *  (deconcentration when its daily free quota lives), nvidia NIM as the
 *  independent fallback — measured 2026-12-23: openrouter free dies on
 *  429 free-models-per-day mid-run while NIM keeps serving (53s latency). */
async function callNemotron(messages: Array<{ role: string; content: string }>, maxTokens: number) {
  const { callLLM } = await import('../llm/unified-llm');
  const base = {
    task: 'fact_check' as const, jsonMode: true, temperature: 0, maxCostUsd: 0.02,
    provider: 'freepool' as const, disableThinking: true, timeoutMs: 280000,
  };
  try {
    return await callLLM({
      ...base, maxTokens,
      forceEndpoint: 'openrouter', forceModel: 'nvidia/nemotron-3-ultra-550b-a55b:free',
      messages: messages as any,
    });
  } catch {
    return await callLLM({
      ...base, maxTokens,
      forceEndpoint: 'nvidia', forceModel: 'nvidia/nemotron-3-ultra-550b-a55b',
      messages: messages as any,
    });
  }
}

const CLASSIFY_SYSTEM = `You classify sentences from an analytical artifact. The ONLY question: can this sentence, as written, be confirmed or refuted by checking it against a source text?

For EACH numbered sentence decide exactly one class:
- "fait": a concrete, checkable proposition — an event, date, number, actor action, attributed statement or opinion (even a judgment, if someone voiced it: "experts rate X unlikely"), an official position, or a documented trend with identifiable actors and scope. Attributed or documentable normative claims ARE faits: if a text can state them, they are checkable.
- "analyse": a vague, sweeping or purely interpretive claim that NO source text can confirm or refute as written — unscoped consensus talk ("the Arab consensus dissolved"), causal significance judgments without an attributable owner, or evaluative framing floating free of any checkable event.
- "objectif": the purpose or aim of a study/article ("this article examines…", "the paper aims to…") — a goal is not a result.
- "sans_contexte": the sentence cannot be understood standalone — unresolved references, missing actors, fragment.
- "these": a theoretical or evaluative claim that represents the AUTHOR's analysis or opinion — interpretive but attributable ("normalization reshapes regional order", "the accords entrench a peace-first logic"). Use this for interpretive claims a specific author advances, NOT for vague unattributable consensus talk (analyse).

Examples:
"The UAE normalized relations with Israel in 2020" → fait
"MEAD is an integrated radar and missile-defense network" → fait (a definition is checkable)
"Long-term peace cannot be achieved without taking the Palestinian issue into account" → fait (a position a text can state or attribute)
"Support for an independent Palestine diminished" → fait (documentable trend with identifiable scope)
"The Arab consensus dissolved" → analyse (no actor, no event, no scope — uncheckable as written)
"The Arab League's position has been one of strict non-recognition of Israel" → fait (the official position of a named organization — checkable even when worded strongly: "strict", "unwavering")
"The main barrier to tourism is the psychological barrier" → fait when the text states it as a documented finding — a checkable attributed claim, not free-floating interpretation
"Bilateral security interaction is grounded in a source" → analyse (meta, circular)
"This article examines the drivers of normalization" → objectif (a stated AIM — compare "the study finds X" which would be fait)
"The incident injured 13 people" → sans_contexte (which incident?)

Return strict JSON: {"classes": ["fait"|"analyse"|"objectif"|"sans_contexte"|"these", ...]} — one per input sentence, in order. Nothing else.`;

/** Stage-2 LLM classification in batches of 20 — survivors of stage 1 only.
 *  Unjudged sentences are REJECTED (directive: what the verifier cannot
 *  judge is rejected). */
export async function classifyFactualityBatches(
  survivors: FactualityDecision[],
  opts: { batchSize?: number; label?: string } = {},
): Promise<FactualityDecision[]> {
  const batchSize = opts.batchSize ?? 20;
  const label = opts.label ?? '[factuality]';
  const out: FactualityDecision[] = [];
  for (let b = 0; b < survivors.length; b += batchSize) {
    const batch = survivors.slice(b, b + batchSize);
    const userMsg = batch.map((d, k) => `[${k + 1}] ${d.text}`).join('\n');
    let parsed: any = null;
    for (let tryN = 0; tryN < 2 && parsed === null; tryN++) {
      try {
        const r = await callNemotron([
          { role: 'system', content: CLASSIFY_SYSTEM },
          { role: 'user', content: `Classify these ${batch.length} sentences:\n\n${userMsg}` },
        ], 2000);
        parsed = JSON.parse(r.content ?? 'null');
      } catch (e) {
        console.warn(`${label} classify batch ${Math.floor(b / batchSize) + 1} attempt ${tryN + 1} failed: ${String(e).slice(0, 80)}`);
      }
    }
    const classes: string[] = Array.isArray(parsed?.classes) ? parsed.classes : [];
    batch.forEach((d, k) => {
      const cls = String(classes[k] ?? '').toLowerCase();
      if (cls === 'fait') out.push({ ...d, pass: true, reason: 'ok', llmClass: cls });
      else if (cls === 'these') out.push({ ...d, pass: true, reason: 'ok', llmClass: 'these' });
      else if (cls === 'analyse') out.push({ ...d, pass: false, reason: 'llm_analyse', llmClass: cls });
      else if (cls === 'objectif') out.push({ ...d, pass: false, reason: 'llm_objectif', llmClass: cls });
      else if (cls === 'sans_contexte') out.push({ ...d, pass: false, reason: 'llm_sans_contexte', llmClass: cls });
      else out.push({ ...d, pass: false, reason: 'llm_unjudged', llmClass: cls || 'missing' });
    });
  }
  // batch-truncation repair: sentences the batch never classified (missing
  // array entries, not outright refusals) get one individual retry before
  // the unjudged-rejected rule applies — a batch cough must not silently
  // cost checkable facts.
  const missing = out.filter(d => d.reason === 'llm_unjudged');
  for (const d of missing) {
    try {
      const r = await callNemotron([
        { role: 'system', content: CLASSIFY_SYSTEM },
        { role: 'user', content: `Classify these 1 sentences:\n\n[1] ${d.text}` },
      ], 2000);
      const parsed = JSON.parse(r.content ?? 'null');
      const cls = String(parsed?.classes?.[0] ?? '').toLowerCase();
      if (cls === 'fait' || cls === 'these') { d.pass = true; d.reason = 'ok'; d.llmClass = cls; }
      else if (['analyse', 'objectif', 'sans_contexte'].includes(cls)) {
        d.reason = ('llm_' + cls) as FactualityDecision['reason'];
        d.llmClass = cls;
      }
    } catch { /* stays unjudged-rejected */ }
  }
  return out;
}

/** Full two-stage pipeline. */
export async function filterFactuality(
  texts: string[],
  opts: { batchSize?: number; label?: string; useLLM?: boolean } = {},
): Promise<FactualityDecision[]> {
  const stage1 = texts.map(deterministicFactualityCheck);
  if (opts.useLLM === false) return stage1;
  const survivors = stage1.filter(d => d.pass);
  const classified = await classifyFactualityBatches(survivors, opts);
  const byText = new Map(classified.map(c => [c.text, c]));
  return stage1.map(d => (d.pass ? (byText.get(d.text) ?? { ...d, pass: false, reason: 'llm_unjudged' as const }) : d));
}
