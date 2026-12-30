import { renderDossier } from './dossier';
import type { RunStore } from './run-store';
import type { Plan, ResearchResult, ScenarioEstimate, ThesesResult, WriterDeps, WriterInput } from './types';

const SYSTEM = `You are the lead analyst of a prospective think tank. A specialist attacked your thesis and new research came back.

1. Revise or replace the thesis in light of the new facts. Say what changed. Replacing it is allowed.
2. Write the argument as 6 to 9 steps. Each step is one sentence that follows from the previous one, with the fact ids that support it. A step that is pure reasoning may have no id.
3. Mark the weakest step. Give the best objection to the thesis, and your honest answer.
4. List the weaknesses that research did not settle.
5. Give three scenarios up to one horizon date. They are mutually exclusive and cover every outcome. One of them must be a rival answer, described fairly. Say in which ones the thesis holds.
6. Give exactly four yes-or-no tests, each with a date before the horizon. Anyone can check them in the news. None may already be true TODAY.

Leaving facts out is part of the job: use only those that move the argument.
Use only facts from the dossier. An institute's opinion is not an official position.

Think in plain text first. Then end with one JSON block:
\`\`\`json
{"thesis":"","whatChanged":"","steps":[{"claim":"","factIds":["F1"]}],"weakestStep":0,"objection":"","answer":"","unresolved":[""],"horizon":"YYYY-MM-DD","scenarios":[{"name":"","description":"","thesisHolds":true}],"tests":[{"question":"","by":"YYYY-MM-DD"}]}
\`\`\``;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function validatePlan(d: any, known: Set<string>, today: string): string | null {
  if (!d.thesis) return 'thesis is missing';
  if (!Array.isArray(d.steps) || d.steps.length < 6 || d.steps.length > 9) return '6 to 9 steps are required';
  const unknown = d.steps.flatMap((s: any) => s.factIds ?? []).filter((id: string) => !known.has(id));
  if (unknown.length) return `unknown fact ids: ${unknown.join(', ')}`;
  if (!ISO.test(d.horizon ?? '') || d.horizon <= today) return 'horizon must be a future YYYY-MM-DD date';
  if (!Array.isArray(d.scenarios) || d.scenarios.length !== 3) return 'exactly three scenarios are required';
  if (d.scenarios.some((s: any) => !s.name || !s.description)) return 'each scenario needs a name and a description';
  const holds = d.scenarios.filter((s: any) => s.thesisHolds === true).length;
  if (holds === 0 || holds === 3) return 'the thesis must hold in one or two scenarios, not in none or all';
  if (!Array.isArray(d.tests) || d.tests.length !== 4) return 'exactly four tests are required';
  if (d.tests.some((t: any) => !t.question || !ISO.test(t.by ?? '') || t.by <= today || t.by > d.horizon)) return 'each test needs a question and a date between today and the horizon';
  if (!d.objection || !d.answer) return 'objection and answer are required';
  return null;
}

export async function planArgument(
  store: RunStore, input: WriterInput, theses: ThesesResult, research: ResearchResult,
): Promise<Plan> {
  const thesis = theses.candidates[theses.chosen];
  const rivals = theses.candidates.filter((_, i) => i !== theses.chosen);
  const found = research.items.map((it, i) =>
    `${i + 1}. ${it.weakness.kind}: ${it.weakness.problem}\n   new facts: ${it.newFactIds.join(', ') || 'none, not settled'}`).join('\n');
  const user = `QUESTION: ${input.question}\nTODAY: ${input.today}\n\nYOUR THESIS: ${thesis.claim} (by ${thesis.by})\nMECHANISM: ${thesis.why}\nLEAST SURE OF: ${theses.leastSure}\nRIVALS:\n${rivals.map(r => `- ${r.claim} (by ${r.by})`).join('\n')}\n\nWEAKNESSES RAISED\n${found}\n\nDOSSIER, INCLUDING THE NEW FACTS\n${renderDossier(input.facts, input.sources)}`;
  const known = new Set(input.facts.map(f => f.id));
  const plan = await store.step('4-plan', { SYSTEM, user }, () =>
    store.askData<Plan>({ step: 'plan', role: 'writer', system: SYSTEM, user, maxTokens: 9000 }, d => validatePlan(d, known, input.today)));
  return { ...plan, unresolved: (plan.unresolved ?? []).filter(Boolean) };
}

/** Whole percentages that sum to exactly 100 (largest remainder). */
export function wholePercents(probabilities: number[]): number[] {
  const total = probabilities.reduce((a, b) => a + b, 0);
  const raw = probabilities.map(p => (p / total) * 100);
  const out = raw.map(Math.floor);
  const order = raw.map((v, i) => ({ i, r: v - Math.floor(v) })).sort((a, b) => b.r - a.r);
  const missing = 100 - out.reduce((a, b) => a + b, 0);
  for (let k = 0; k < missing; k++) out[order[k].i]++;
  return out;
}

export async function estimateScenarios(
  store: RunStore, deps: WriterDeps, input: WriterInput, plan: Plan,
): Promise<ScenarioEstimate[]> {
  const used = new Set(plan.steps.flatMap(s => s.factIds));
  const evidence = input.facts.filter(f => used.has(f.id)).map(f => `[${f.id}] ${f.fait}`);
  const context = `Research question: ${input.question}. Today is ${input.today}. Horizon: ${plan.horizon}. The scenarios are mutually exclusive and exhaustive: probabilities sum to 100%.`;
  const args = {
    question: `Which scenario best describes the situation on ${plan.horizon}?`,
    scenarios: plan.scenarios.map(({ name, description }) => ({ name, description })), evidence, context,
  };
  return store.step('5-scenarios', args, async () => {
    store.reserve(0.05, 'scenarios');
    const res = await deps.forecast(args);
    store.charge(res.costUsd, 'scenarios', 'forecast');
    return res.scenarios;
  });
}

const pct = (p: number) => Math.round(p * 100);

export function scenarioTable(scenarios: ScenarioEstimate[]): string {
  const whole = wholePercents(scenarios.map(s => s.probability));
  const rows = scenarios.map((s, i) => {
    const low = Math.min(pct(s.low), whole[i]);
    const high = Math.max(pct(s.high), whole[i]);
    return `| **${s.name}.** ${s.description.replace(/\|/g, '/')} | ${whole[i]}% | ${low}–${high}% |`;
  });
  return ['| Scenario | Estimate | Range across our methods |', '|---|---|---|', ...rows].join('\n');
}

/** Probability of the headline claim: the scenarios in which it holds. */
export function thesisProbability(plan: Plan, scenarios: ScenarioEstimate[]): number {
  const whole = wholePercents(scenarios.map(s => s.probability));
  return plan.scenarios.reduce((sum, s, i) => sum + (s.thesisHolds ? whole[i] : 0), 0);
}
