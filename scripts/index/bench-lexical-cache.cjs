'use strict';

// Uses the worker's Prisma client. The comparison table lives only in one
// transaction and is dropped on commit (or rolled back on failure).
const { PrismaClient } = require('@prisma/client');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');

const client = new PrismaClient();
const vector = "to_tsvector('english', coalesce(s.title,'') || ' ' || coalesce(s.abstract,''))";
const percentile = (v, p) => v.slice().sort((a, b) => a - b)[Math.ceil(v.length * p) - 1];

async function run(tx) {
  await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '30s'");
  const ids = await tx.$queryRawUnsafe(`SELECT id,title FROM public."Source"
    WHERE embedding IS NOT NULL AND "embeddingModel" NOT IN ('none','')
      AND "deletedAt" IS NULL AND length(title)>20 ORDER BY md5(id) LIMIT 20`);
  if (ids.length !== 20) throw Error('Need 20 comparable titles');
  await tx.$executeRawUnsafe(`CREATE TEMP TABLE lexical_bench ON COMMIT DROP AS
    SELECT s.id, ${vector} AS lex FROM public."Source" s`);
  await tx.$executeRawUnsafe('ALTER TABLE lexical_bench ADD PRIMARY KEY (id)');
  await tx.$executeRawUnsafe('CREATE INDEX ON lexical_bench USING gin (lex)');
  await tx.$executeRawUnsafe('ANALYZE lexical_bench');
  const [storage] = await tx.$queryRawUnsafe(`SELECT count(*)::int AS documents,
    pg_total_relation_size('pg_temp.lexical_bench')::float8 AS bytes FROM lexical_bench`);
  const durations = { baseline: [], cached: [] };
  const idHash = createHash('sha256');
  let mismatches = 0;
  for (const [i, sample] of ids.entries()) {
    const terms = (sample.title.match(/[\p{L}\p{N}]{3,}/gu) || []).slice(0, 10).join(' | ');
    if (!terms) throw Error('Sample has no query terms');
    idHash.update(JSON.stringify([sample.id, terms]));
    const results = {};
    for (const arm of (i % 2 ? ['cached', 'baseline'] : ['baseline', 'cached'])) {
      const v = arm === 'cached' ? 'c.lex' : vector;
      const join = arm === 'cached' ? 'JOIN pg_temp.lexical_bench c ON c.id=s.id' : '';
      const t = performance.now();
      const hits = await tx.$queryRawUnsafe(`SELECT s.id,s.title,ts_rank_cd(${v},q) AS score
        FROM public."Source" s ${join} CROSS JOIN to_tsquery('english',$1) AS q
        WHERE ${v} @@ q AND s."deletedAt" IS NULL
        ORDER BY score DESC,s.id LIMIT 10`, terms);
      durations[arm].push(Math.round(performance.now() - t));
      results[arm] = hits.map(({ id, score }) => [id, score]);
    }
    if (!results.baseline.length || JSON.stringify(results.baseline) !== JSON.stringify(results.cached)) mismatches++;
  }
  return {
    ...storage, queries: ids.length, sampleHash: idHash.digest('hex'), mismatches,
    latencyMs: Object.fromEntries(Object.entries(durations).map(([arm, v]) =>
      [arm, { p50: percentile(v, .5), p95: percentile(v, .95), max: Math.max(...v) }])),
  };
}

client.$transaction(run, { isolationLevel: 'RepeatableRead', timeout: 240000 })
  .then(report => { console.log(JSON.stringify(report)); if (report.mismatches) process.exitCode = 1; })
  .catch(err => { console.error(err.code ?? err.name, err.meta?.message ?? err.message); process.exitCode = 1; })
  .finally(() => client.$disconnect());
