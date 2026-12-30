/**
 * Radar -> questions ready for writer v2. Publishes nothing, writes nothing in the database.
 *   node --import tsx scripts/radar-subjects.mts --dir runs/radar-1 --max 3
 * Then, for the subject you keep:
 *   node --import tsx scripts/writer-v2.mts --input runs/radar-1/subject-1.json --dir runs/note-1 --cap 0.60 --until dossier
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

try { (process as any).loadEnvFile('.env.local'); } catch { /* variables may already be set */ }
const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const dir = arg('dir', 'runs/radar');
const max = Number(arg('max', '3'));
if (!(max >= 1 && max <= 5)) { console.error('--max must be between 1 and 5'); process.exit(2); }

const load = async (p: string): Promise<any> => { const m: any = await import(p); return m.default ?? m; };
const { runTopicRadar } = await load('../lib/agent/topic-radar');
const { editorialTriage, diversifyTriagePool } = await load('../lib/agent/editor-in-chief');
const { verifyDispatchQuestion } = await load('../lib/agent/question-verifiers');
const { pickSubjects } = await load('../lib/agent/writer-v2/radar');

try {
  const out = await pickSubjects({
    sweep: async () => (await runTopicRadar({ maxTopics: 40, includeAcademic: false, bypassCache: true })).topics,
    triage: (topics: any[], n: number) => editorialTriage(diversifyTriagePool(topics, { k: 15, minScore: 40 }), { maxPublications: n }),
    verify: verifyDispatchQuestion,
    log: console.log,
  }, new Date().toISOString().slice(0, 10), max);
  mkdirSync(dir, { recursive: true });
  out.subjects.forEach((s: unknown, i: number) => writeFileSync(path.join(dir, `subject-${i + 1}.json`), JSON.stringify(s, null, 1)));
  writeFileSync(path.join(dir, 'radar.json'), JSON.stringify(out, null, 1));
  console.log(`DONE: ${out.subjects.length} subjects, ${out.refused.length} refused, $${out.costUsd.toFixed(4)}`);
  process.exit(out.subjects.length ? 0 : 1);
} catch (e) {
  console.error(`STOP: ${(e as Error).message}`);
  process.exit(1);
}
