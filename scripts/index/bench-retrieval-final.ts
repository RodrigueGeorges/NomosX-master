/* eslint-disable no-console */
/**
 * Final retrieval measurement: dense (pgvector+HNSW), sparse (multilingual
 * FTS+GIN) and fused hybrid latency on the production corpus, plus a
 * qualitative spot check of hit relevance for French and English queries.
 *
 *   ENABLE_PG_FTS=1 EMBEDDING_BACKEND=nvidia node --env-file=.env.local --import tsx scripts/index/bench-retrieval-final.ts
 */
import { prisma } from '../../lib/db';

const QUERIES = [
  "politique monétaire et inflation en zone euro",
  "european strategic autonomy defense deterrence",
  "climate carbon border adjustment mechanism",
  "santé publique épidémiologie pandémie",
  "artificial intelligence regulation european union",
  "réforme des retraites marché du travail",
  "energy transition electricity grid renewables",
  "china taiwan semiconductor supply chain",
  "french yellow vests protest movement",
  "central bank digital currency eurozone",
];

async function main() {
  process.env.ENABLE_PG_FTS = '1';
  const se = await import('../../lib/agent/semantic-engine');

  console.log('== dense arm (pgvector) ==');
  const denseLat: number[] = [];
  for (const q of QUERIES) {
    const t = Date.now();
    const r = await se.semanticSearch(q, { limit: 10 });
    denseLat.push(Date.now() - t);
    if (q === QUERIES[0] || q === QUERIES[8]) {
      console.log(`  sample "${q.slice(0, 30)}":`, r.slice(0, 3).map(x => `${x.similarity.toFixed(2)} ${x.title.slice(0, 55)}`).join(' | '));
    }
  }
  denseLat.sort((a, b) => a - b);
  console.log(`dense: p50=${denseLat[Math.floor(denseLat.length / 2)]}ms p95=${denseLat[Math.floor(denseLat.length * 0.95) - 1] ?? denseLat[denseLat.length - 1]}ms max=${denseLat[denseLat.length - 1]}ms`);

  console.log('== sparse arm (multilingual FTS) ==');
  const sparseLat: number[] = [];
  for (const q of QUERIES) {
    const t = Date.now();
    const r = await se.sparseSearch(q, { limit: 10 });
    sparseLat.push(Date.now() - t);
    if (q === QUERIES[8]) console.log(`  sample FR "${q.slice(0, 30)}":`, r.slice(0, 3).map(x => `${x.sparseScore.toFixed(3)} ${x.title.slice(0, 55)}`).join(' | '));
  }
  sparseLat.sort((a, b) => a - b);
  console.log(`sparse: p50=${sparseLat[Math.floor(sparseLat.length / 2)]}ms max=${sparseLat[sparseLat.length - 1]}ms`);

  console.log('== hybrid fused ==');
  const hybLat: number[] = [];
  let hitsTotal = 0;
  for (const q of QUERIES) {
    const t = Date.now();
    const r = await se.hybridSearch(q, { limit: 10 });
    hybLat.push(Date.now() - t);
    hitsTotal += r.length;
  }
  hybLat.sort((a, b) => a - b);
  console.log(`hybrid: p50=${hybLat[Math.floor(hybLat.length / 2)]}ms max=${hybLat[hybLat.length - 1]}ms meanHits=${(hitsTotal / QUERIES.length).toFixed(1)}`);
  console.log('target: p95 < 500ms —', Math.max(...hybLat) < 500 ? 'PASS (max)' : 'see distribution');
  process.exit(0);
}
main().catch(e => { console.error('ERR', String(e).slice(0, 200)); process.exit(1); });
