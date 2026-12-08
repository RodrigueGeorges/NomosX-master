/* eslint-disable no-console */
/**
 * Backbone embedding driver — continuous, throttled, resume-safe, pgvector-only.
 *
 * Storage design: vectors are written ONLY to the native pgvector column
 * (6 KB/row at 1536 dims) plus the embeddingModel tag. The legacy Float[]
 * fallback column is intentionally skipped — at 12 KB/row it would double
 * vector storage for zero retrieval benefit, since the dense arm of hybrid
 * search reads the pgvector column through the HNSW index.
 *
 * Poison-row handling (measured 2026-12-06): NVIDIA NIM rejects batches with
 * HTTP 422 "input rejected by content safety screening" when ANY row trips
 * the filter — an academic corpus necessarily contains violence/health/
// security research. One poison row was killing 49 good rows and the driver
 * livelocked reselecting the same batch. On failure the batch is bisected
 * recursively; singletons that still fail are tagged embeddingModel =
 * 'excluded:content-screening' so they are never retried nor embedded with
 * a wrong-space fallback — lexical search still covers them.
 *
 *   EMBEDDING_BACKEND=nvidia node --env-file=.env.local --import tsx scripts/index/embed-backbone.ts [--rpm 100] [--max 2000000] [--stats-only]
 */
import { prisma } from '../../lib/db';
import { embedBatchDetailed, activeEmbeddingModel, getEmbeddingHealth, exemptMassEncodingFromNimCap } from '../../lib/agent/semantic-engine';

function arg(flag: string, dflt: number): number {
  const i = process.argv.indexOf(flag);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
}

const EXCLUDED_TAG = 'excluded:content-screening';

interface Row { id: string; title: string; abstract: string }

async function coverage() {
  const model = activeEmbeddingModel();
  const rows = await prisma.$queryRawUnsafe<any[]>(
    `SELECT count(*)::int total,
            count(embedding) FILTER (WHERE "embeddingModel" = '${model}')::int embedded,
            count(*) FILTER (WHERE "embeddingModel" = '${EXCLUDED_TAG}')::int excluded
     FROM "Source" WHERE "deletedAt" IS NULL`
  );
  return rows[0] as { total: number; embedded: number; excluded: number };
}

async function persist(rows: Row[], embeddings: number[][], model: string): Promise<number> {
  let written = 0;
  const writes: Promise<any>[] = [];
  for (let i = 0; i < rows.length; i++) {
    const vec = embeddings[i];
    if (!vec || vec.every(v => v === 0)) continue;
    const lit = `[${vec.join(',')}]`;
    writes.push(prisma.$executeRawUnsafe(
      `UPDATE "Source" SET embedding = '${lit}'::vector, "embeddingModel" = '${model}' WHERE id = '${String(rows[i].id).replace(/'/g, "''")}'`
    ));
    written++;
  }
  for (let i = 0; i < writes.length; i += 25) {
    await Promise.allSettled(writes.slice(i, i + 25));
  }
  return written;
}

async function tagExcluded(row: Row): Promise<void> {
  await prisma.$executeRawUnsafe(
    `UPDATE "Source" SET "embeddingModel" = '${EXCLUDED_TAG}' WHERE id = '${String(row.id).replace(/'/g, "''")}'`
  );
}

/**
 * Embed a batch with recursive bisection on failure. Returns rows embedded.
 */
async function embedWithBisect(rows: Row[], model: string, depth = 0): Promise<number> {
  if (rows.length === 0) return 0;
  const texts = rows.map(r => `${r.title}\n\n${r.abstract}`.trim().slice(0, 2000) || ' ');
  const { embeddings, model: embedModel } = await embedBatchDetailed(texts, 'search_document');
  const usable = embedModel === model ? embeddings.filter(e => e.length === 1536 && e.some(x => x !== 0)).length : 0;

  if (usable === rows.length) {
    return persist(rows, embeddings, model);
  }
  if (rows.length === 1) {
    // CRITICAL (measured 2026-12-07): only genuine content-screening rejections
    // may be excluded permanently. During NIM throttling/degradation the same
    // bisection reaches singletons whose failure is transient (429/5xx/network)
    // — tagging those excluded wrongfully removes valid rows forever. The
    // discriminator is the error itself: HTTP 422 / content-safety is a property
    // of the text; anything else is a property of the moment.
    const err = getEmbeddingHealth().lastError;
    if (/content safety|content-screening|HTTP 422/i.test(err)) {
      console.warn(`[embed-backbone] excluding poison row ${rows[0].id.slice(0, 60)} — ${err.slice(0, 80)}`);
      await tagExcluded(rows[0]);
    } else {
      console.warn(`[embed-backbone] singleton failed on transient error, NOT excluding ${rows[0].id.slice(0, 60)} — ${err.slice(0, 80)}`);
    }
    return 0;
  }
  // bisect
  const mid = Math.ceil(rows.length / 2);
  const a = await embedWithBisect(rows.slice(0, mid), model, depth + 1);
  const b = await embedWithBisect(rows.slice(mid), model, depth + 1);
  return a + b;
}

async function main() {
  // Mass encoding is the legitimate bulk use of NIM — structurally exempt from
  // the runtime fallback cap (review 2026-12-08): the cap governs incidental
  // worker embedding only. Without this a watchdog-respawned shard would stop
  // after 200 documents.
  exemptMassEncodingFromNimCap();
  const rpm = arg('--rpm', 100);
  const max = arg('--max', 2000000);
  // --shard i/n: parallel drivers partition the candidate space by hash,
  // no row overlap (hashtext is stable within a postgres major version)
  const batchSize = arg('--batch', 50);
  const shardIdx = process.argv.indexOf('--shard');
  const [shardI, shardN] = shardIdx > 0 ? process.argv[shardIdx + 1].split('/').map(Number) : [0, 1];
  const shardClause = shardN > 1 ? ` AND (hashtext(id) & 2147483647) % ${shardN} = ${shardI}` : '';
  const model = activeEmbeddingModel();
  console.log(`[embed-backbone] model=${model} rpm=${rpm} max=${max} shard=${shardI}/${shardN}`);
  if (model === 'none') { console.error('[embed-backbone] no embedding backend available — aborting'); process.exit(1); }

  const c0 = await coverage();
  console.log(`[embed-backbone] coverage: ${c0.embedded}/${c0.total} (${((c0.embedded / Math.max(c0.total, 1)) * 100).toFixed(1)}%), excluded ${c0.excluded}`);
  if (process.argv.includes('--stats-only')) process.exit(0);

  const minIntervalMs = 60000 / rpm;
  let done = 0;
  let excluded = 0;
  let consecutiveTotalFailures = 0;
  let backoffMs = 0;
  const started = Date.now();

  for (;;) {
    if (done >= max) { console.log(`[embed-backbone] reached --max ${max}`); break; }

    const rowsAll = await prisma.$queryRawUnsafe<Row[]>(
      `SELECT id, title, COALESCE(abstract, '') abstract FROM "Source"
       WHERE "deletedAt" IS NULL AND (embedding IS NULL OR "embeddingModel" IS DISTINCT FROM '${model}') AND "embeddingModel" IS DISTINCT FROM '${EXCLUDED_TAG}'${shardClause}
       LIMIT ${batchSize}`
    );
    if (rowsAll.length === 0) { console.log('[embed-backbone] nothing left to embed'); break; }

    const t0 = Date.now();
    const before = await countExcludedDelta();
    const embedded = await embedWithBisect(rowsAll, model);
    const excludedNow = await countExcludedDelta();
    excluded += Math.max(0, excludedNow - before);
    const elapsed = Date.now() - t0;
    done += embedded;

    if (embedded > 0) {
      consecutiveTotalFailures = 0;
      backoffMs = 0;
    } else {
      consecutiveTotalFailures++;
      backoffMs = Math.min((backoffMs || 5000) * 2, 120000);
      console.warn(`[embed-backbone] batch fully failed (${consecutiveTotalFailures}) — backoff ${backoffMs / 1000}s — ${getEmbeddingHealth().lastError.slice(0, 100)}`);
      if (consecutiveTotalFailures >= 10) {
        console.error('[embed-backbone] 10 consecutive total failures — backend dead or quota wall, stopping. Progress is persisted.');
        break;
      }
    }

    if (done % 500 < 50) {
      const rate = done / Math.max((Date.now() - started) / 60000, 0.01);
      console.log(`[embed-backbone] +${done} total (${rate.toFixed(0)}/min, ${excluded} excluded), batch ${elapsed}ms`);
    }

    const wait = Math.max(backoffMs, minIntervalMs - elapsed);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
  }

  const c = await coverage();
  console.log(`[embed-backbone] DONE coverage: ${c.embedded}/${c.total} (${((c.embedded / Math.max(c.total, 1)) * 100).toFixed(1)}%), excluded ${c.excluded}, embedded this run: ${done}`);
  process.exit(0);
}

let excludedBaseline: number | null = null;
async function countExcludedDelta(): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::int c FROM "Source" WHERE "embeddingModel" = '${EXCLUDED_TAG}'`);
  const c = rows[0]?.c ?? 0;
  if (excludedBaseline === null) excludedBaseline = c;
  return c - excludedBaseline;
}

main().catch(err => { console.error(err); process.exit(1); });
