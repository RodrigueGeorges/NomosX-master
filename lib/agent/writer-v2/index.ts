/**
 * Writer v2 — choose a thesis, attack it, complete the dossier, plan, write
 * in prose, verify, read once more. See docs/WRITER_V2.md.
 *
 * It adds no gate and changes no threshold: judge, jury and publication gate
 * run afterwards, unchanged. It never publishes.
 */
import { assemble } from './assemble';
import { attackThesis } from './critic';
import { buildDossier } from './intake';
import { SCENARIO_SLOT, writeDraft } from './draft';
import { estimateScenarios } from './forecast';
import { planArgument } from './plan';
import { researchWeaknesses } from './research';
import { RunStore, WriterStopError } from './run-store';
import { proposeTheses } from './thesis';
import type { ResearchResult, ThesesResult, Weakness, WriterDeps, WriterInput, WriterResult } from './types';
import { finalRead, Verifier, verifyAndRepair } from './verify';

export * from './types';
export { RunStore, WriterStopError, BudgetExceededError } from './run-store';

export interface RunOptions {
  dir: string;
  capUsd: number;
  /** 'dossier' = collection only, 'research' = steps 1 to 3, 'plan' = 1 to 5, 'draft' = 1 to 6, 'all' = everything. */
  until?: 'dossier' | 'research' | 'plan' | 'draft' | 'all';
}

export interface PartialRun {
  dossier: WriterInput;
  theses?: ThesesResult;
  weaknesses?: Weakness[];
  research?: ResearchResult;
  result?: WriterResult;
  draft?: string;
  costUsd: number;
}

/** Pass an input without facts to start from the bare question. */
export async function runWriterV2(given: WriterInput, deps: WriterDeps, options: RunOptions): Promise<PartialRun> {
  if (!given.question.trim()) throw new WriterStopError('a question is required');
  if (given.facts.length > 0 && given.facts.length < 8) throw new WriterStopError('at least 8 verified facts are required');
  const until = options.until ?? 'all';
  for (const role of ['critic', 'checker', 'forecaster'] as const) {
    if (deps.family(role) === deps.family('writer')) throw new WriterStopError(`the ${role} cannot be of the writer's family`);
  }
  if (deps.family('forecaster') === deps.family('critic')) throw new WriterStopError('the forecasters must come from three families');
  const store = new RunStore(options.dir, options.capUsd, deps);
  const input: WriterInput = given.facts.length ? given : await buildDossier(store, deps, given.question, given.today);

  if (until === 'dossier') return { dossier: input, costUsd: store.spentUsd };

  const theses = await proposeTheses(store, input);
  const weaknesses = await attackThesis(store, input, theses.candidates[theses.chosen]);
  const research = await researchWeaknesses(store, deps, input, weaknesses);
  const partial: PartialRun = { dossier: input, theses, weaknesses, research, costUsd: store.spentUsd };
  if (until === 'research') return partial;

  const full: WriterInput = { ...input, facts: [...input.facts, ...research.facts], sources: [...input.sources, ...research.sources] };
  const plan = await planArgument(store, full, theses, research);
  const scenarios = await estimateScenarios(store, full, plan);
  if (until === 'plan') return { ...partial, costUsd: store.spentUsd };

  const draft = await writeDraft(store, full, plan, scenarios);
  if (!draft.includes(SCENARIO_SLOT)) throw new WriterStopError('the draft has no scenario slot');
  if (until === 'draft') return { ...partial, draft, costUsd: store.spentUsd };

  const verifier = new Verifier(store, deps, full, plan, scenarios);
  const checked = await store.step('7-verified', { draft, facts: full.facts, plan, scenarios }, async () => {
    const repaired = await verifyAndRepair(store, deps, full, draft, verifier);
    const read = await finalRead(store, deps, repaired.blocks, verifier);
    return { ...read, dropped: repaired.dropped, repairs: repaired.repairs };
  });
  const { note, sentenceMap } = assemble(checked.blocks, full.facts, full.sources, scenarios);
  return {
    ...partial, draft, costUsd: store.spentUsd,
    result: { note, draft, facts: full.facts, sources: full.sources, plan, scenarios, sentenceMap, dropped: checked.dropped, costUsd: store.spentUsd },
  };
}
