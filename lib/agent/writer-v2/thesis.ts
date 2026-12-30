import { renderDossier } from './dossier';
import type { RunStore } from './run-store';
import type { ThesesResult, WriterInput } from './types';

const SYSTEM = `You are the lead analyst of a prospective think tank. Read the whole dossier before you answer.

Propose THREE rival answers to the question. They must disagree with each other.
For each one give:
- claim: one sentence, falsifiable, with a date.
- why: the mechanism, in two or three sentences.
- for: the 4 to 6 facts that carry it, by id.
- against: the facts that hurt it most, by id.
- breaksIf: the single observation that would prove it wrong.

Then choose one. Say why it beats the other two, and what you are least sure of.
Do not choose the safest claim. Choose the one the evidence best supports.
Use only facts from the dossier. An institute's opinion is not an official position.

Think in plain text first. Then end with one JSON block:
\`\`\`json
{"candidates":[{"claim":"","why":"","for":["F1"],"against":["F2"],"breaksIf":""}],"chosen":0,"reason":"","leastSure":""}
\`\`\`
"chosen" is the index of your choice: 0, 1 or 2.`;

export async function proposeTheses(store: RunStore, input: WriterInput): Promise<ThesesResult> {
  const known = new Set(input.facts.map(f => f.id));
  const user = `QUESTION: ${input.question}\nTODAY: ${input.today}\n\nDOSSIER\n${renderDossier(input.facts, input.sources)}`;
  return store.step('1-theses', { SYSTEM, user }, () =>
    store.askData<ThesesResult>({ step: 'theses', role: 'writer', system: SYSTEM, user, maxTokens: 8000 }, d => {
      if (!Array.isArray(d.candidates) || d.candidates.length !== 3) return 'exactly three candidates are required';
      if (![0, 1, 2].includes(d.chosen)) return '"chosen" must be 0, 1 or 2';
      for (const c of d.candidates) {
        if (!c.claim || !c.breaksIf) return 'each candidate needs a claim and a breaksIf';
        const unknown = [...(c.for ?? []), ...(c.against ?? [])].filter((id: string) => !known.has(id));
        if (unknown.length) return `unknown fact ids: ${unknown.join(', ')}`;
        if ((c.for ?? []).length < 3) return 'each candidate needs at least three supporting facts';
      }
      return null;
    }));
}
