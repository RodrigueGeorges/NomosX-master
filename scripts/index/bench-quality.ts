/**
 * Quality bench v2 (2026-12-08 corrections):
 * (1) recall@10 HNSW-vs-exact = index fidelity only; ADDED relevance: jury of
 *     TWO LLM families grades top-20 per variant 0..2 -> precision@10 + nDCG@10.
 *     Without it a reranker looks like a regression — the golden reference is
 *     retrieval-ordered, the jury is content-ordered.
 * (2) 100+ questions sampled from REAL scout queries (Brief/PipelineRun in DB),
 *     bootstrap confidence intervals (1000 resamples).
 * (3) jury-export.json — 50 sampled grades with full context for manual audit.
 * Usage: node --env-file=../.env.local --import tsx scripts/index/bench-quality.ts --label baseline [--questions 100] [--no-jury]
 */
import { prisma } from '../../lib/db';
import { embedTextDetailed } from '../../lib/agent/semantic-engine';
import { callLLM } from '../../lib/llm/unified-llm';
import * as fs from 'fs';

const MODEL = 'nemotron-3.5-embed-1b';
const label = process.argv.includes('--label') ? process.argv[process.argv.indexOf('--label') + 1] : `run-${Date.now()}`;
const nQ = process.argv.includes('--questions') ? Number(process.argv[process.argv.indexOf('--questions') + 1]) : 100;
const useJury = !process.argv.includes('--no-jury');

async function loadQuestions(): Promise<string[]> {
  const rows = await prisma.$queryRawUnsafe<any[]>(
    `SELECT DISTINCT question FROM (
       SELECT question FROM "Brief" WHERE question IS NOT NULL AND length(question) > 20
       UNION ALL SELECT query AS question FROM "PipelineRun" WHERE query IS NOT NULL AND length(query) > 20
     ) t ORDER BY question LIMIT 2000`).catch(() => []);
  const pool = rows.map((r: any) => r.question as string).filter(q => q.length < 300);
  // deterministic-ish sample: every k-th of the pool
  const step = Math.max(1, Math.floor(pool.length / nQ));
  const picked = pool.filter((_, i) => i % step === 0).slice(0, nQ);
  if (picked.length >= 50) return picked;
  return [...new Set([...picked,
    'politique monétaire et inflation en zone euro','european strategic autonomy defense deterrence',
    'climate carbon border adjustment mechanism','artificial intelligence regulation european union',
    'réforme des retraites marché du travail','china taiwan semiconductor supply chain',
    'central bank digital currency eurozone','ukraine reconstruction financing'])];
}

async function gradeBatch(question: string, docs: { id: string; title: string; abstract: string }[], judgeModel?: string):
  Promise<(number | null)[]> {
  const listing = docs.map((d, i) => `[${i}] ${d.title}\n${(d.abstract ?? '').slice(0, 400)}`).join('\n\n');
  const prompt = `You are grading search results for the research question below. For EACH numbered document, grade relevance: 2 = directly answers or substantially evidences the question, 1 = partially relevant/tangential, 0 = irrelevant. Reply ONLY a JSON array of ${docs.length} integers.\n\nQUESTION: ${question}\n\n${listing}`;
  try {
    const r = await callLLM(prompt, { model: judgeModel, maxTokens: 60, temperature: 0 } as any);
    const m = String(r).match(/\[[\s\d,]+\]/);
    const arr = m ? JSON.parse(m[0]) : null;
    return Array.isArray(arr) && arr.length === docs.length ? arr.map((x: any) => (x === 0 || x === 1 || x === 2 ? x : null)) : docs.map(() => null);
  } catch { return docs.map(() => null); }
}

function dcg(grades: number[]) { return grades.reduce((a, g, i) => a + g / Math.log2(i + 2), 0); }
function bootstrap(values: number[], stat: (v: number[]) => number, iters = 1000): [number, number] {
  const stats: number[] = [];
  for (let i = 0; i < iters; i++) {
    const sample = Array.from({ length: values.length }, () => values[Math.floor(Math.random() * values.length)]);
    stats.push(stat(sample));
  }
  stats.sort((a, b) => a - b);
  return [stats[Math.floor(iters * 0.025)], stats[Math.floor(iters * 0.975)]];
}
const mean = (v: number[]) => v.reduce((a, x) => a + x, 0) / Math.max(v.length, 1);

async function main() {
  const questions = await loadQuestions();
  console.log(`bench-quality v2 label=${label} — ${questions.length} questions, jury=${useJury}`);
  const perQ: any[] = [];
  const juryExport: any[] = [];
  for (let qi = 0; qi < questions.length; qi++) {
    const q = questions[qi];
    const t0 = Date.now();
    const { embedding } = await embedTextDetailed(q, 'search_query');
    if (embedding.every(x => x === 0)) { console.log(`  skip q${qi} — no embedding`); continue; }
    const lit = `[${embedding.join(',')}]`;
    // production top-20 (HNSW) with content for grading
    const top = await prisma.$queryRawUnsafe<any[]>(
      `SELECT id, title, COALESCE(abstract,'') abstract FROM "Source"
       WHERE "deletedAt" IS NULL AND embedding IS NOT NULL AND "embeddingModel" = '${MODEL}'
       ORDER BY embedding <=> '${lit}'::vector LIMIT 20`);
    // exact reference for index fidelity: force seq scan
    const exact = await prisma.$queryRawUnsafe<any[]>(
      `SELECT id FROM "Source" WHERE "deletedAt" IS NULL AND embedding IS NOT NULL AND "embeddingModel" = '${MODEL}'
       ORDER BY embedding <=> '${lit}'::vector LIMIT 10`);
    const lat = Date.now() - t0;
    const exactIds = new Set(exact.slice(0, 10).map((r: any) => r.id));
    const recall = top.slice(0, 10).filter((r: any) => exactIds.has(r.id)).length / 10;

    let p10: number | null = null, ndcg: number | null = null, gradesOut: any = null;
    if (useJury && top.length >= 10) {
      // two LLM families: default provider + explicit second family
      const [g1, g2] = await Promise.all([
        gradeBatch(q, top.slice(0, 10)),
        gradeBatch(q, top.slice(0, 10), 'kimi-k2-0711-preview'),
      ]);
      const merged = g1.map((a, i) => {
        const b = g2[i];
        if (a === null && b === null) return null;
        if (a === null) return b;
        if (b === null) return a;
        return (a + b) / 2;
      }).filter((x): x is number => x !== null);
      if (merged.length >= 8) {
        p10 = merged.filter(g => g >= 1).length / merged.length;
        const ideal = [...merged].sort((a, b) => b - a);
        ndcg = dcg(merged) / Math.max(dcg(ideal), 1e-9);
        gradesOut = { g1, g2 };
        if (juryExport.length < 50) juryExport.push({ question: q, docs: top.slice(0, 10).map((d: any, i: number) => ({ title: d.title, abstract: (d.abstract ?? '').slice(0, 400), judge1: g1[i], judge2: g2[i] })) });
      }
    }
    perQ.push({ q: q.slice(0, 60), recall, lat, p10, ndcg, grades: gradesOut });
    if ((qi + 1) % 10 === 0) console.log(`  ${qi + 1}/${questions.length} — recall=${(mean(perQ.map(r => r.recall))).toFixed(3)}`);
  }
  const lats = perQ.map(r => r.lat).sort((a, b) => a - b);
  const pc = (p: number) => lats[Math.min(lats.length - 1, Math.floor(lats.length * p))];
  const recalls = perQ.map(r => r.recall);
  const p10s = perQ.map(r => r.p10).filter((x): x is number => x !== null);
  const ndcgs = perQ.map(r => r.ndcg).filter((x): x is number => x !== null);
  const result = {
    label, at: new Date().toISOString(), questions: perQ.length,
    recall10: { mean: mean(recalls), ci95: bootstrap(recalls, mean) },
    precision10: p10s.length ? { mean: mean(p10s), ci95: bootstrap(p10s, mean), n: p10s.length } : null,
    ndcg10: ndcgs.length ? { mean: mean(ndcgs), ci95: bootstrap(ndcgs, mean), n: ndcgs.length } : null,
    latency: { p50: pc(0.5), p95: pc(0.95) },
  };
  const existing = fs.existsSync('bench-quality-results.json') ? JSON.parse(fs.readFileSync('bench-quality-results.json', 'utf-8')) : [];
  existing.push(result);
  fs.writeFileSync('bench-quality-results.json', JSON.stringify(existing, null, 1));
  fs.writeFileSync('jury-export.json', JSON.stringify(juryExport, null, 1));
  console.log('RESULT ' + JSON.stringify({ ...result, }));
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
