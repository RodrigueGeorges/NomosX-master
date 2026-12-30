/**
 * Final judge and jury on a finished writer v2 run. Publishes nothing.
 *   node --import tsx scripts/judge-note.mts --run runs/note-1 --input runs/radar-1/subject-1.json --cap 0.40
 * Interrupted or a juror silent: run the same command again, the votes already cast are kept.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

try { (process as any).loadEnvFile('.env.local'); } catch { /* variables may already be set */ }
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0 || !process.argv[i + 1]) { console.error(`missing --${name}`); process.exit(2); }
  return process.argv[i + 1];
};
if (process.env.NOMOSX_HOLD_PUBLICATION !== '1') { console.error('REFUSE: NOMOSX_HOLD_PUBLICATION must be 1'); process.exit(2); }
const run = arg('run');
const cap = Number(arg('cap'));
if (!(cap > 0 && cap <= 1)) { console.error('--cap must be between 0 and 1 dollar'); process.exit(2); }
const read = (name: string) => readFileSync(path.join(run, name), 'utf8');
for (const f of ['note.md', 'base.json', 'sentence-map.json']) if (!existsSync(path.join(run, f))) { console.error(`REFUSE: ${f} is missing, the run is not finished`); process.exit(2); }

const load = async (p: string): Promise<any> => { const m: any = await import(p); return m.default ?? m; };
const { judgeNote } = await load('../lib/agent/writer-v2/judge');
const { RunStore, incompleteAnswer } = await load('../lib/agent/writer-v2/run-store');
const { callLLM } = await load('../lib/llm/unified-llm');
const jury = await load('../lib/agent/binary-criteria-judge');

const deps: any = {
  log: console.log,
  wait: (ms: number) => new Promise(r => setTimeout(r, ms)),
  final: async (system: string, user: string) => {
    const r = await callLLM({ task: 'final_judge', temperature: 0.1, maxTokens: 8000, disableThinking: true, enableCache: false, traceName: 'writer-v2:final-judge', messages: [{ role: 'system', content: system }, { role: 'user', content: user }] });
    return { content: String(r.content ?? ''), family: String(r.effectiveFamily ?? r.family), model: r.model, costUsd: r.costUsd ?? 0, incomplete: incompleteAnswer(r) };
  },
  seats: jury.DEFAULT_JURY_SEATS,
  familyOf: jury.seatFamily,
  criteria: Object.keys(jury.CRITERIA_LABELS),
  aggregate: jury.aggregateJury,
  vote: (seat: any, criterion: string, note: string, question: string) => jury.judgeOneCriterion(criterion, {
    html: note, question, producerFamily: 'glm', provider: seat.provider, forceEndpoint: seat.forceEndpoint, forceModel: seat.forceModel, disableThinking: seat.disableThinking,
  }, jury.htmlToProse(note), ''),
};
const dir = path.join(run, 'judgement');
try {
  const verdict = await judgeNote(new RunStore(dir, cap, deps), deps, {
    question: JSON.parse(readFileSync(arg('input'), 'utf8')).question,
    note: read('note.md'), facts: JSON.parse(read('base.json')), sentenceMap: JSON.parse(read('sentence-map.json')),
  });
  writeFileSync(path.join(dir, 'verdict.json'), JSON.stringify(verdict, null, 1));
  console.log(`JUDGE ${verdict.judge.publishable ? 'YES' : 'NO'}: ${verdict.judge.reason}`);
  for (const d of verdict.judge.deviations) console.log(`  - "${d.sentence.slice(0, 90)}": ${d.deviation}`);
  console.log(`JURY ${verdict.jury.passedCount}/${verdict.jury.total}${verdict.jury.error ? ` (${verdict.jury.error})` : ''}`);
  for (const c of verdict.jury.criteria) if (!c.passed) console.log(`  - ${c.id}: ${c.reason}`);
  console.log(`DONE ${verdict.passed ? 'PASSED' : 'NOT PASSED'}: $${verdict.costUsd.toFixed(4)}, note ${verdict.noteSha256.slice(0, 12)}. Nothing was published.`);
  process.exit(verdict.passed ? 0 : 1);
} catch (e) {
  console.error(`STOP: ${(e as Error).message}`);
  process.exit(1);
}
