/**
 * Writer v2 runner. It never publishes and never touches the database.
 *
 *   node --import tsx scripts/writer-v2.mts --input in.json --dir runs/x --cap 0.50 [--until dossier|research|plan|draft|all]
 *
 * in.json: {"question": "...", "today": "YYYY-MM-DD", "facts": "path.json", "sources": ["path.json", ...]}
 * or only {"question": "...", "today": "YYYY-MM-DD"}: the engine then collects its own dossier.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
try { (process as any).loadEnvFile('.env.local'); } catch { /* variables may already be set */ }

const arg = (name: string, fallback?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  const v = i > 0 ? process.argv[i + 1] : fallback;
  if (v === undefined) { console.error(`missing --${name}`); process.exit(2); }
  return v;
};
if (process.env.NOMOSX_HOLD_PUBLICATION !== '1') { console.error('REFUSE: NOMOSX_HOLD_PUBLICATION must be 1'); process.exit(2); }

const dir = arg('dir');
const cap = Number(arg('cap'));
const until = arg('until', 'all') as 'dossier' | 'research' | 'plan' | 'draft' | 'all';
if (!(cap > 0 && cap <= 5)) { console.error('--cap must be between 0 and 5 dollars'); process.exit(2); }
if (!['dossier', 'research', 'plan', 'draft', 'all'].includes(until)) { console.error('bad --until'); process.exit(2); }

const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const spec = read(arg('input'));

const load = async (p: string): Promise<any> => { const m: any = await import(p); return m.default ?? m; };
const { fromLegacy } = await load('../lib/agent/writer-v2/legacy-input');
const { runWriterV2 } = await load('../lib/agent/writer-v2/index');
const { liveDeps } = await load('../lib/agent/writer-v2/live-deps');

// Without "facts", the engine collects its own dossier from the question.
const input = spec.facts ? fromLegacy(spec.question, spec.today, read(spec.facts), spec.sources.map(read))
  : { question: spec.question, today: spec.today, facts: [], sources: [] };
console.log(`${input.facts.length} facts, ${input.sources.length} sources, cap $${cap}, until ${until}`);
mkdirSync(dir, { recursive: true });
try {
  const run = await runWriterV2(input, liveDeps(), { dir, capUsd: cap, until });
  const out = (name: string, data: unknown) => writeFileSync(path.join(dir, name), typeof data === 'string' ? data : JSON.stringify(data, null, 1));
  if (run.draft) out('draft.md', run.draft);
  if (run.result) {
    out('note.md', run.result.note);
    out('sentence-map.json', run.result.sentenceMap);
    out('base.json', run.result.facts);
    out('dropped.json', run.result.dropped);
  }
  console.log(`DONE until ${until}: $${run.costUsd.toFixed(4)}`);
  process.exit(0);
} catch (e) {
  console.error(`STOP: ${(e as Error).message}`);
  process.exit(1);
}
