import { renderDossier } from './dossier';
import type { RunStore } from './run-store';
import { WEAKNESS_KINDS, type Thesis, type Weakness, type WriterInput } from './types';

export const MAX_WEAKNESSES = 8;

/** The critic never scores and never blocks: it produces research to do. */
const SYSTEM = `You are a senior specialist of this subject, asked to destroy this thesis in public.
You are given the thesis and the dossier behind it.

List at most ${MAX_WEAKNESSES} weaknesses, the most damaging first. Look especially for:
- ANTECEDENT: something presented as new, or as a reaction, that already existed before.
- LATEST_STATE: an event in the 90 days before TODAY that changes or completes a claim.
- OTHER_CAUSE: a simpler or different motive than the one the thesis gives an actor.
- DENIAL: an actor who disputes what is attributed to them, or a condition placed on them.
- OVERSTATEMENT: "one", "only", "never", "all", or a generalisation from a few cases.
- CONTRADICTION: a claim that a fact already in the dossier refutes. Give its id.
- MISSING_MEASURE: the number that would show how strong the main mechanism is, and how it changed over time.
- WEAK_SOURCE: a claim the thesis needs that rests only on press or on an unnamed person, or on a source marked CAUTION. Query the official text, dataset or named statement behind it.

For each weakness give what is wrong, and ONE web query of 3 to 8 words that would settle it.
Name the actors in the query. Do not repeat a query.
If you rely on your own knowledge, set "fromMemory" to true: it is a lead to check, not a fact.

Think in plain text first. Then end with one JSON block:
\`\`\`json
{"weaknesses":[{"kind":"ANTECEDENT","problem":"","query":"","factIds":[],"fromMemory":true}]}
\`\`\``;

export async function attackThesis(store: RunStore, input: WriterInput, thesis: Thesis): Promise<Weakness[]> {
  const user = `QUESTION: ${input.question}\nTODAY: ${input.today}\n\nTHESIS: ${thesis.claim} (by ${thesis.by})\nMECHANISM: ${thesis.why}\nCARRIED BY: ${thesis.for.join(', ')}\n\nDOSSIER\n${renderDossier(input.facts, input.sources, 0)}`;
  const out = await store.step('2-critic', { SYSTEM, user }, () =>
    store.askData<{ weaknesses: Weakness[] }>({ step: 'critic', role: 'critic', system: SYSTEM, user, maxTokens: 6000 }, d => {
      if (!Array.isArray(d.weaknesses) || d.weaknesses.length === 0) return 'at least one weakness is required';
      for (const w of d.weaknesses) {
        if (!WEAKNESS_KINDS.includes(w.kind)) return `unknown kind ${w.kind}`;
        if (!w.problem || !w.query) return 'each weakness needs a problem and a query';
      }
      return null;
    }));
  return out.weaknesses.slice(0, MAX_WEAKNESSES).map(w => ({ ...w, factIds: w.factIds ?? [], fromMemory: w.fromMemory !== false }));
}
