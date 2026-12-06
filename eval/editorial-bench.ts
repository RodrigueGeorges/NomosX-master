/* eslint-disable no-console */
/**
 * Editorial bench — replay the editorial controls on frozen notes, offline.
 *
 * A Radar run costs ~$0.70 and ~90 min to test ONE note. The bench replays
 * the rendered-contract scan, the binary judge (single or jury) and the
 * compressor on notes already produced, and measures how far the judge
 * agrees with the editor-in-chief's own labels. ~$0.01-0.03 per note.
 *
 *   # 1. Freeze the last N notes (published + held) and create the label sheet
 *   node --env-file=../.env.local --import tsx eval/editorial-bench.ts export 20
 *
 *   # 2. Fill eval/editorial-bench/labels.csv by hand: 1/0 per criterion +
 *   #    human_publishable (leave blank what you have not judged)
 *
 *   # 3. Replay (contract only = $0; single judge; or 3-family jury)
 *   node --import tsx eval/editorial-bench.ts run --contract-only
 *   node --env-file=../.env.local --import tsx eval/editorial-bench.ts run --single
 *   node --env-file=../.env.local --import tsx eval/editorial-bench.ts run --jury
 *
 *   # 4. Add one HTML file by hand (e.g. scripts/output-funnel.html)
 *   node --import tsx eval/editorial-bench.ts add scripts/output-funnel.html
 *
 * Output: eval/editorial-bench/results-<mode>-<date>.json + an agreement
 * table (accuracy, Cohen's kappa, false holds, false passes per criterion).
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkRenderedContract } from '../lib/agent/editorial-contract';
import { BENCH_CRITERIA, agreement, parseCsv, parseLabel, toCsv } from '../lib/agent/editorial-bench-metrics';

const DIR = path.join(process.cwd(), 'eval', 'editorial-bench');
const NOTES = path.join(DIR, 'notes');
const LABELS = path.join(DIR, 'labels.csv');
const HEADER = ['id', 'title', 'status', 'trust', 'annotator', 'human_publishable', ...BENCH_CRITERIA.map(c => `human_${c}`), 'notes'];

function readLabels(): Array<Record<string, string>> {
  return fs.existsSync(LABELS) ? parseCsv(fs.readFileSync(LABELS, 'utf8')) : [];
}

function writeLabels(rows: Array<Record<string, string | number>>) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(LABELS, toCsv(rows, HEADER));
}

function upsertLabel(row: Record<string, string | number>) {
  const rows = readLabels() as Array<Record<string, string | number>>;
  if (!rows.some(r => r.id === row.id)) rows.push(row);
  writeLabels(rows);
}

async function exportNotes(n: number) {
  const { prisma } = await import('../lib/db');
  const pubs = await prisma.thinkTankPublication.findMany({
    where: { status: { in: ['PUBLISHED', 'HELD'] } },
    orderBy: { createdAt: 'desc' },
    take: n,
    select: { id: true, title: true, html: true, status: true, trustScore: true },
  });
  fs.mkdirSync(NOTES, { recursive: true });
  for (const p of pubs) {
    fs.writeFileSync(path.join(NOTES, `${p.id}.html`), p.html);
    upsertLabel({ id: p.id, title: p.title.slice(0, 120), status: p.status, trust: p.trustScore });
  }
  console.log(`exported ${pubs.length} notes → ${NOTES}\nlabel sheet → ${LABELS} (fill human_* columns with 1/0)`);
  await prisma.$disconnect();
}

function addNote(file: string) {
  const id = path.basename(file).replace(/\.html?$/i, '');
  fs.mkdirSync(NOTES, { recursive: true });
  fs.copyFileSync(file, path.join(NOTES, `${id}.html`));
  const title = fs.readFileSync(file, 'utf8').match(/<title>([^<]*)<\/title>/i)?.[1] ?? id;
  upsertLabel({ id, title: title.slice(0, 120), status: 'MANUAL', trust: '' });
  console.log(`added ${id}`);
}

async function run(mode: 'contract' | 'single' | 'jury', limit: number, annotator?: string) {
  // --annotator rodrigue|claude-expert: measure agreement against one rater only.
  const labels = new Map(readLabels().filter(r => !annotator || r.annotator === annotator).map(r => [r.id, r]));
  const files = fs.existsSync(NOTES) ? fs.readdirSync(NOTES).filter(f => f.endsWith('.html')).slice(0, limit) : [];
  if (files.length === 0) throw new Error(`no notes in ${NOTES} — run "export" or "add" first`);
  const judgeMod = mode === 'contract' ? null : await import('../lib/agent/binary-criteria-judge');
  const results: Array<Record<string, unknown>> = [];
  let cost = 0;

  for (const f of files) {
    const id = f.replace(/\.html$/, '');
    const html = fs.readFileSync(path.join(NOTES, f), 'utf8');
    const question = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, '').trim() ?? labels.get(id)?.title ?? id;
    const contract = checkRenderedContract(html);
    let judge: { criteria: Array<{ id: string; passed: boolean; reason: string }>; costUsd: number; error?: string } | null = null;
    if (judgeMod) {
      const input = { html, question, context: { renderedContract: { present: contract.present, missing: contract.missing } } };
      judge = mode === 'jury' ? await judgeMod.judgeBinaryCriteriaJury(input) : await judgeMod.judgeBinaryCriteria(input);
      cost += judge?.costUsd ?? 0;
    }
    results.push({ id, contract, judge });
    const failed = judge?.criteria.filter(c => !c.passed).map(c => c.id) ?? [];
    console.log(`${id.slice(0, 28).padEnd(28)} contract missing: ${contract.missing.join(',') || '—'}${judge ? ` | judge ${8 - failed.length}/8${failed.length ? ` (${failed.join(',')})` : ''}` : ''}`);
  }

  // Agreement with the editor's labels, only on labelled cells.
  const table = [];
  if (mode !== 'contract') {
    for (const c of BENCH_CRITERIA) {
      const human: boolean[] = [], judged: boolean[] = [];
      for (const r of results) {
        const h = parseLabel(labels.get(r.id as string)?.[`human_${c}`]);
        const j = (r.judge as { criteria?: Array<{ id: string; passed: boolean }> } | null)?.criteria?.find(x => x.id === c)?.passed;
        if (h !== null && typeof j === 'boolean') { human.push(h); judged.push(j); }
      }
      if (human.length) table.push(agreement(c, human, judged));
    }
    const humanPub: boolean[] = [], judgePub: boolean[] = [];
    for (const r of results) {
      const h = parseLabel(labels.get(r.id as string)?.human_publishable);
      const crit = (r.judge as { criteria?: Array<{ passed: boolean }> } | null)?.criteria;
      if (h !== null && crit?.length) { humanPub.push(h); judgePub.push(crit.every(c => c.passed)); }
    }
    if (humanPub.length) table.push(agreement('PUBLISHABLE (all 8)', humanPub, judgePub));
  }
  if (table.length) {
    console.log('\ncriterion              n   accuracy  kappa  false holds  false passes');
    for (const t of table) {
      console.log(`${t.criterion.padEnd(22)} ${String(t.n).padStart(2)}   ${(t.accuracy * 100).toFixed(0).padStart(5)} %  ${t.kappa === null ? '  —  ' : t.kappa.toFixed(2).padStart(5)}  ${String(t.falseHolds).padStart(11)}  ${String(t.falsePasses).padStart(12)}`);
    }
    console.log('\nkappa ≥ 0.6 = usable as a gate; 0.4-0.6 = advisory only; < 0.4 = do not gate on it.');
  } else if (mode !== 'contract') {
    console.log('\nno labelled cells yet — fill human_* columns in labels.csv to measure agreement');
  }

  const out = path.join(DIR, `results-${mode}-${new Date().toISOString().slice(0, 10)}.json`);
  fs.writeFileSync(out, JSON.stringify({ mode, notes: results.length, costUsd: cost, agreement: table, results }, null, 2));
  console.log(`\n${results.length} notes, $${cost.toFixed(3)} → ${out}`);
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  const flag = (f: string) => process.argv.includes(f);
  const limitIdx = process.argv.indexOf('--limit');
  const limit = limitIdx > 0 ? Number(process.argv[limitIdx + 1]) : Infinity;
  const annIdx = process.argv.indexOf('--annotator');
  const annotator = annIdx > 0 ? process.argv[annIdx + 1] : undefined;
  if (cmd === 'export') return exportNotes(Number(arg ?? 20));
  if (cmd === 'add' && arg) return addNote(arg);
  if (cmd === 'run') return run(flag('--contract-only') ? 'contract' : flag('--single') ? 'single' : 'jury', limit, annotator);
  console.log('usage: editorial-bench.ts export <n> | add <file.html> | run [--contract-only|--single|--jury] [--limit n] [--annotator name]');
}

main().catch(err => { console.error(err); process.exit(1); });
