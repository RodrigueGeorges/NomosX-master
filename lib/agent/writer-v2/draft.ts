import { renderDossier } from './dossier';
import { scenarioTable, thesisProbability } from './plan';
import type { RunStore } from './run-store';
import type { Plan, ScenarioEstimate, WriterInput } from './types';

export const SCENARIO_SLOT = '{{SCENARIOS}}';

const SYSTEM = `You write for a prospective think tank. Write the note from the argument plan.
The reader is a busy decision-maker who knows the field but not this file.

ARGUMENT
- The title is a claim, not a topic.
- The first section answers the question at once: the claim, its date, its probability as given.
- Follow the plan. Each paragraph moves the argument one step. Vary their shape and length. A list is for real lists.
- Give the strongest case against your view its own section, and answer it honestly.
- Leave out facts that do not move the argument.

FACTS
- After each factual sentence put the id of the fact it rests on, before the full stop: "... in March [F12]."
- One fact per cited sentence. Write it in your own words: never more than six words in a row from the source.
- A cited sentence is checked alone: name its actor. Never start one with "it", "they" or "the three states".
- Keep the strength of the source: a possibility stays a possibility, one official stays one official.
- Say who said it. An institute's opinion is not an official position. Introduce each person at first mention.
- Sentences without an id are your analysis. Never hide a date, a number or an event in them.
- Each argument section rests on at least one official document, dataset or research institute. Press reports events; it does not carry an argument alone. If only press exists, say so in the section.
- A source marked CAUTION never carries an argument alone. If replications failed or were mixed, say so in the sentence that follows. Never accuse an author.
- Use only facts from the dossier. If something important is missing, say that it is missing.

SECTIONS, in this order, with ## headings that say something
1. The answer
2. Two or three sections of argument
3. The case against our view
4. Who wants what: a table with the columns Actor, Wants, Lever, Constraint
5. Scenarios: put ${SCENARIO_SLOT} alone on a line, the table is inserted there. Then the four tests as a numbered list, and which answers would change your mind.
6. What this implies: one short paragraph for each main actor of the table, with something to do or to watch
7. Limits: what the evidence cannot show, including every unsettled weakness

STYLE
- Short sentences, plain words, concrete subjects, active verbs.
- No filler, no "landscape", "pivotal", "underscores", "in conclusion", no rhetorical question.
- 900 to 1,300 words. Shorter is better if nothing is lost.

Output the note in Markdown and nothing else. The title is a # heading. No bibliography.`;

export function draftPrompt(input: WriterInput, plan: Plan, scenarios: ScenarioEstimate[]): { system: string; user: string } {
  const steps = plan.steps.map((s, i) => `${i + 1}. ${s.claim}${s.factIds.length ? ` [${s.factIds.join(', ')}]` : ''}${i === plan.weakestStep ? ' (weakest step)' : ''}`).join('\n');
  const user = `QUESTION: ${input.question}
TODAY: ${input.today}

PLAN
Thesis: ${plan.thesis}
Probability of the thesis by ${plan.horizon}: ${thesisProbability(plan, scenarios)}%
Steps:
${steps}
Best objection: ${plan.objection}
Our answer: ${plan.answer}
Unsettled weaknesses: ${plan.unresolved.join(' | ') || 'none'}

SCENARIO TABLE (inserted by the system, do not copy it)
${scenarioTable(scenarios)}

FOUR TESTS
${plan.tests.map((t, i) => `${i + 1}. ${t.question} (by ${t.by})`).join('\n')}

DOSSIER
${renderDossier(input.facts, input.sources)}`;
  return { system: SYSTEM, user };
}

export async function writeDraft(store: RunStore, input: WriterInput, plan: Plan, scenarios: ScenarioEstimate[]): Promise<string> {
  const { system, user } = draftPrompt(input, plan, scenarios);
  return store.step('6-draft', { system, user }, async () => {
    const text = await store.ask({ step: 'draft', role: 'writer', system, user, maxTokens: 10000 });
    return text.replace(/^```(?:markdown|md)?\s*\n/, '').replace(/\n```\s*$/, '').trim();
  });
}
