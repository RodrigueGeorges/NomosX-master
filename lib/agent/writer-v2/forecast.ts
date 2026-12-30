import { renderDossier } from './dossier';
import type { RunStore } from './run-store';
import type { Plan, Role, ScenarioEstimate, WriterInput } from './types';

/**
 * Three forecasters from three model families, each alone with the whole
 * dossier. They see neither the thesis nor each other. The estimate is their
 * plain average and the range is their real disagreement: nothing pushes the
 * numbers towards certainty afterwards.
 */
export const FORECASTERS: Role[] = ['writer', 'critic', 'forecaster'];

const SYSTEM = `You are an independent forecaster. Give the probability of each scenario on the horizon date.

1. Start from the base rate: name the class of similar past situations and how often each outcome followed.
2. Adjust with the dossier. Weigh what points each way. An announcement is not an act.
3. Ask what you would regret if you turned out wrong.

The scenarios exclude each other and cover every outcome: the probabilities add up to 100.
Use whole numbers from 1 to 97. If you do not know, stay close to the base rate.

Reason briefly. Then end with one JSON block, probabilities in the order of the scenarios:
\`\`\`json
{"baseRate":"","probabilities":[0,0,0],"reason":"","wouldChange":""}
\`\`\``;

export interface Vote { baseRate: string; probabilities: number[]; reason: string; wouldChange: string }

export function validateVote(d: any, count: number): string | null {
  const p = d?.probabilities;
  if (!Array.isArray(p) || p.length !== count || p.some((x: unknown) => typeof x !== 'number' || !Number.isFinite(x))) return `exactly ${count} probabilities are required`;
  if (p.some((x: number) => x < 1 || x > 97)) return 'each probability is a number from 1 to 97';
  const sum = p.reduce((a: number, b: number) => a + b, 0);
  if (Math.abs(sum - 100) > 2) return `the probabilities add up to ${sum}, not 100`;
  return d.baseRate ? null : 'the base rate is missing';
}

export function pool(scenarios: Array<{ name: string; description: string }>, votes: Vote[]): ScenarioEstimate[] {
  const shares = votes.map(v => {
    const sum = v.probabilities.reduce((a, b) => a + b, 0);
    return v.probabilities.map(p => p / sum);
  });
  return scenarios.map(({ name, description }, i) => {
    const each = shares.map(s => s[i]);
    return { name, description, probability: each.reduce((a, b) => a + b, 0) / each.length, low: Math.min(...each), high: Math.max(...each) };
  });
}

export async function estimateScenarios(store: RunStore, input: WriterInput, plan: Plan): Promise<ScenarioEstimate[]> {
  const list = plan.scenarios.map((s, i) => `${i + 1}. ${s.name}: ${s.description}`).join('\n');
  const user = `QUESTION: ${input.question}\nTODAY: ${input.today}\nHORIZON: ${plan.horizon}\n\nSCENARIOS\n${list}\n\nDOSSIER\n${renderDossier(input.facts, input.sources)}`;
  const { scenarios } = await store.step('5-scenarios', { SYSTEM, user, FORECASTERS }, async () => {
    const votes: Array<Vote & { role: Role }> = [];
    for (const role of FORECASTERS) {
      const vote = await store.askData<Vote>({ step: `forecast:${role}`, role, system: SYSTEM, user, maxTokens: 6000 }, d => validateVote(d, plan.scenarios.length));
      votes.push({ role, ...vote });
    }
    return { scenarios: pool(plan.scenarios, votes), votes };
  });
  return scenarios;
}
