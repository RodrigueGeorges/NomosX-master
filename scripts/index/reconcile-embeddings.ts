/**
 * Embedding reconciliation (2026-12-08): embedded + remaining + excluded MUST
 * equal total. Any gap is a leak — rows invisible to every query. Categories:
 *  embedded   — has vector + correct model tag
 *  wrongspace — has vector but wrong/missing model tag (reselected by driver)
 *  remaining  — NULL embedding or model mismatch, not excluded (backlog)
 *  excluded   — tagged excluded:content-screening
 *  LEAK       — rows that fall in none of the driver's selection clauses
 * Run: node --env-file=../.env.local --import tsx scripts/index/reconcile-embeddings.ts
 */
import { prisma } from '../../lib/db';

async function main() {
  const model = 'nemotron-3.5-embed-1b';
  const r = await prisma.$queryRawUnsafe<any[]>(`
    SELECT
      count(*)::int total,
      count(*) FILTER (WHERE embedding IS NOT NULL AND "embeddingModel" = '${model}')::int embedded,
      count(*) FILTER (WHERE embedding IS NOT NULL AND "embeddingModel" <> '${model}' AND "embeddingModel" <> 'excluded:content-screening')::int wrongspace,
      count(*) FILTER (WHERE "embeddingModel" = 'excluded:content-screening')::int excluded,
      count(*) FILTER (WHERE embedding IS NULL AND "embeddingModel" IS NULL)::int remaining_clean,
      count(*) FILTER (WHERE embedding IS NULL AND "embeddingModel" <> 'excluded:content-screening' AND "embeddingModel" IS NOT NULL)::int null_vec_tagged,
      count(*) FILTER (WHERE embedding IS NOT NULL AND "embeddingModel" IS NULL)::int vec_untagged
    FROM "Source" WHERE "deletedAt" IS NULL`);
  const x = r[0];
  // the driver selects: embedding IS NULL OR embeddingModel <> model — minus excluded
  const driver_visible = await prisma.$queryRawUnsafe<any[]>(`
    SELECT count(*)::int c FROM "Source" WHERE "deletedAt" IS NULL
      AND (embedding IS NULL OR "embeddingModel" IS DISTINCT FROM '${model}')
      AND "embeddingModel" IS DISTINCT FROM 'excluded:content-screening'`);
  const remaining = driver_visible[0].c;
  const accounted = x.embedded + remaining + x.excluded;
  const leak = x.total - accounted;
  console.log(JSON.stringify({
    total: x.total, embedded: x.embedded, wrongspace_selfhealing: x.wrongspace,
    remaining_backlog: remaining, excluded: x.excluded,
    null_vec_but_tagged: x.null_vec_tagged, vec_but_untagged: x.vec_untagged,
    accounted, leak,
    verdict: leak === 0 ? 'RECONCILED — no leak' : `LEAK of ${leak} rows — invisible to every clause`,
  }, null, 1));
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
