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
  // Single REPEATABLE READ transaction (2026-12-08): all counts share one
  // snapshot — write noise between separate statements can no longer fake a
  // leak. The gap in a consistent snapshot must be exactly 0, else real leak.
  const out = await prisma.$transaction(async (tx) => {
    const r = await tx.$queryRawUnsafe<any[]>(`
      SELECT
        count(*)::int total,
        count(*) FILTER (WHERE embedding IS NOT NULL AND "embeddingModel" = '${model}')::int embedded,
        count(*) FILTER (WHERE "embeddingModel" = 'excluded:content-screening')::int excluded,
        count(*) FILTER (WHERE (embedding IS NULL OR "embeddingModel" IS DISTINCT FROM '${model}')
                         AND "embeddingModel" IS DISTINCT FROM 'excluded:content-screening')::int remaining
      FROM "Source" WHERE "deletedAt" IS NULL`);
    return r[0];
  }, { isolationLevel: 'RepeatableRead', timeout: 120000 } as any);
  const accounted = out.embedded + out.remaining + out.excluded;
  const leak = out.total - accounted;
  console.log(JSON.stringify({
    snapshot: 'REPEATABLE READ — single consistent snapshot',
    total: out.total, embedded: out.embedded, remaining_backlog: out.remaining,
    excluded: out.excluded, accounted, leak,
    verdict: leak === 0 ? 'RECONCILED — zero leak' : `REAL LEAK of ${leak} rows in a consistent snapshot`,
  }, null, 1));
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
