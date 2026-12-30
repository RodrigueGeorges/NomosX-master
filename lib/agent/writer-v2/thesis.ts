import { renderDossier } from './dossier';
import type { RunStore } from './run-store';
import type { ThesesResult, WriterInput } from './types';

const SYSTEM = `You are the lead analyst of a prospective think tank. Read the whole dossier before you answer.

Propose THREE rival answers to the question. They must disagree with each other.
Each answer is a FORECAST: it says what will have happened, or not, by a date after TODAY. A description of the present is not an answer, however sharp.
For each one give:
- claim: one plain sentence of at most 40 words. Someone reading the news on that date can say yes or no.
- by: that date, YYYY-MM-DD, 6 to 24 months after TODAY.
- why: the mechanism, in two or three sentences.
- for: the 4 to 6 facts that carry it, by id.
- against: the facts that hurt it most, by id.
- breaksIf: the single observation that would prove it wrong.

Then choose one. Say why it beats the other two, and what you are least sure of.
Do not choose the safest claim. Choose the one the evidence best supports.
Use only facts from the dossier. An institute's opinion is not an official position.

Think in plain text first. Then end with one JSON block:
\`\`\`json
{"candidates":[{"claim":"","why":"","for":["F1"],"against":["F2"],"by":"YYYY-MM-DD","breaksIf":""}],"chosen":0,"reason":"","leastSure":""}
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
        if (!/^\d{4}-\d{2}-\d{2}$/.test(c.by ?? '') || c.by <= input.today) return 'each claim is a forecast with a "by" date after TODAY';
        if (String(c.claim ?? '').split(/\s+/).length > 50) return 'a claim is one sentence of at most 40 words';
        if (!c.claim || !c.breaksIf) return 'each candidate needs a claim and a breaksIf';
        const unknown = [...(c.for ?? []), ...(c.against ?? [])].filter((id: string) => !known.has(id));
        if (unknown.length) return `unknown fact ids: ${unknown.join(', ')}`;
        if ((c.for ?? []).length < 3) return 'each candidate needs at least three supporting facts';
      }
      return null;
    }));
}
