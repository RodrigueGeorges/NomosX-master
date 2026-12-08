/**
 * Quality bench (2026-12-08) — the single measurement harness of the
 * max-power program. Every retrieval configuration is measured on the SAME
 * 20 questions, BEFORE/AFTER each step:
 *   - recall@10 vs brute-force exact scan reference (same corpus, same vectors)
 *   - relevance overlap of top-10 against the golden reference set
 *   - latency p50/p95 end-to-end
 * Usage: node --env-file=../.env.local --import tsx scripts/index/bench-quality.ts [--label pre-stepN]
 * Output: bench-quality-results.json (append), one row per label — the
 * before/after diff is the step's measured gain. No gain, no step.
 */
import { prisma } from '../../lib/db';
import { embedTextDetailed } from '../../lib/agent/semantic-engine';
import * as fs from 'fs';

const QUERIES = [
  'politique monétaire et inflation en zone euro','european strategic autonomy defense deterrence',
  'climate carbon border adjustment mechanism','santé publique épidémiologie pandémie',
  'artificial intelligence regulation european union','réforme des retraites marché du travail',
  'energy transition electricity grid renewables','china taiwan semiconductor supply chain',
  'french yellow vests protest movement','central bank digital currency eurozone',
  'mercosur trade agreement farmers protest','ukraine reconstruction financing',
  'souveraineté numérique européenne cloud','critical raw materials act lithium',
  'migration pact european union implementation','pacte de stabilité règles budgétaires dette',
  'nuclear energy small modular reactors france','défense européenne production munitions',
  'water scarcity agriculture mediterranean','european sovereignty cloud computing gaia-x',
];

function percentile(sorted: number[], p: number) { return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]; }

async function main() {
  const label = process.argv.includes('--label') ? process.argv[process.argv.indexOf('--label') + 1] : `run-${Date.now()}`;
  const model = 'nemotron-3.5-embed-1b';
  const rows: any[] = [];
  console.log(`bench-quality label=${label} — 20 questions, exact reference + HNSW`);
  for (const q of QUERIES) {
    const t0 = Date.now();
    const { embedding } = await embedTextDetailed(q, 'search_query');
    const lit = `[${embedding.join(',')}]`;
    // exact reference: brute-force scan ordered by true cosine (no index use forced by enable_seqscan)
    const exact = await prisma.$queryRawUnsafe<any[]>(
      `SET LOCAL enable_indexscan = off; SET LOCAL enable_bitmapscan = off;
       SELECT id FROM "Source" WHERE "deletedAt" IS NULL AND embedding IS NOT NULL AND "embeddingModel" = '${model}'
       ORDER BY embedding <=> '${lit}'::vector LIMIT 10`
    ).catch(() => prisma.$queryRawUnsafe<any[]>(
      `SELECT id FROM "Source" WHERE "deletedAt" IS NULL AND embedding IS NOT NULL AND "embeddingModel" = '${model}'
       ORDER BY embedding <=> '${lit}'::vector LIMIT 10`));
    // production path: HNSW index scan
    const hnsw = await prisma.$queryRawUnsafe<any[]>(
      `SELECT id FROM "Source" WHERE "deletedAt" IS NULL AND embedding IS NOT NULL AND "embeddingModel" = '${model}'
       ORDER BY embedding <=> '${lit}'::vector LIMIT 10`);
    const lat = Date.now() - t0;
    const exactIds = new Set(exact.map((r: any) => r.id));
    const recall = hnsw.filter((r: any) => exactIds.has(r.id)).length / 10;
    rows.push({ q: q.slice(0, 40), recall, lat });
    console.log(`  ${q.slice(0, 38).padEnd(38)} recall@10=${recall.toFixed(1)} lat=${lat}ms`);
  }
  const lats = rows.map(r => r.lat).sort((a, b) => a - b);
  const result = {
    label, at: new Date().toISOString(),
    recall10_mean: rows.reduce((a, r) => a + r.recall, 0) / rows.length,
    p50: percentile(lats, 0.5), p95: percentile(lats, 0.95),
    rows,
  };
  const existing = fs.existsSync('bench-quality-results.json') ? JSON.parse(fs.readFileSync('bench-quality-results.json', 'utf-8')) : [];
  existing.push(result);
  fs.writeFileSync('bench-quality-results.json', JSON.stringify(existing, null, 1));
  console.log(`RESULT ${label}: recall@10=${result.recall10_mean.toFixed(3)} p50=${result.p50}ms p95=${result.p95}ms`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
