/* eslint-disable no-console */
/**
 * Backbone embedding driver — continuous, throttled, resume-safe, pgvector-only.
 *
 * Storage design: vectors are written ONLY to the native pgvector column
 * (6 KB/row at 1536 dims) plus the embeddingModel tag. The legacy Float[]
 * fallback column is intentionally skipped — at 12 KB/row it would double
 * vector storage (~24 GB at 2M rows) for zero retrieval benefit, since the
 * dense arm of hybrid search reads the pgvector column through the HNSW
 * index. Candidate selection is raw SQL on `embedding IS NULL OR
 * embeddingModel <> active` — no sort over the full table (the Prisma
 * ordering used by backfillEmbeddings seq-scans 700k+ rows per batch).
 *
 *   EMBEDDING_BACKEND=google node --env-file=.env.local --import tsx scripts/index/embed-backbone.ts [--rpm 80] [--max 1000000] [--stats-only]
 */
import { prisma } from '../../lib/db';
import { embedBatchDetailed, activeEmbeddingModel, getEmbeddingHealth } from '../../lib/agent/semantic-engine';

function arg(flag: string, dflt: number): number {
  const i = process.argv.indexOf(flag);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
}

async function coverage() {
  const rows = await prisma.$queryRawUnsafe<any[]>(
    `SELECT count(*)::int total,
            count(embedding) FILTER (WHERE "embeddingModel" = $1)::int embedded
     FROM "Source" WHERE "deletedAt" IS NULL`.replace('$1', `'${activeEmbeddingModel()}'`)
  );
  return rows[0] as { total: number; embedded: number };
}

async function main() {
  const rpm = arg('--rpm', 80);
  const max = arg('--max', 1000000);
  const model = activeEmbeddingModel();
  console.log(`[embed-backbone] model=${model} rpm=${rpm} max=${max}`);
  if (model === 'none') { console.error('[embed-backbone] no embedding backend available — aborting'); process.exit(1); }

  const c0 = await coverage();
  console.log(`[embed-backbone] coverage: ${c0.embedded}/${c0.total} (${((c0.embedded / Math.max(c0.total, 1)) * 100).toFixed(1)}%)`);
  if (process.argv.includes('--stats-only')) process.exit(0);

  const minIntervalMs = 60000 / rpm;
  let done = 0;
  let consecutiveFailures = 0;
  let backoffMs = 0;
  const started = Date.now();

  for (;;) {
    if (done >= max) { console.log(`[embed-backbone] reached --max ${max}`); break; }

    const rows = await prisma.$queryRawUnsafe<any[]>(
      `SELECT id, title, COALESCE(abstract, '') abstract FROM "Source"
       WHERE "deletedAt" IS NULL AND (embedding IS NULL OR "embeddingModel" <> '${model.replace(/'/g, "''")}')
       LIMIT 50`
    );
    if (rows.length === 0) { console.log('[embed-backbone] nothing left to embed'); break; }

    const t0 = Date.now();
    const texts = rows.map(r => `${r.title}\n\n${r.abstract}`.trim().slice(0, 8000) || ' ');
    const { embeddings, model: embedModel } = await embedBatchDetailed(texts, 'search_document');

    let embedded = 0;
    if (embedModel === model) {
      // Persist pgvector + model tag only (see header for the storage rationale)
      const writes: Promise<any>[] = [];
      for (let i = 0; i < rows.length; i++) {
        const vec = embeddings[i];
        if (!vec || vec.every(v => v === 0)) continue;
        const lit = `[${vec.join(',')}]`;
        writes.push(prisma.$executeRawUnsafe(
          `UPDATE "Source" SET embedding = '${lit}'::vector, "embeddingModel" = '${model}' WHERE id = '${String(rows[i].id).replace(/'/g, "''")}'`
        ));
        embedded++;
      }
      // bounded parallelism for the row writes
      for (let i = 0; i < writes.length; i += 25) {
        await Promise.allSettled(writes.slice(i, i + 25));
      }
    }
    const elapsed = Date.now() - t0;
    done += embedded;

    if (embedded > 0) {
      consecutiveFailures = 0;
      backoffMs = 0;
    } else {
      consecutiveFailures++;
      backoffMs = Math.min((backoffMs || 5000) * 2, 300000);
      console.warn(`[embed-backbone] batch produced 0 embeddings (fail ${consecutiveFailures}) — backoff ${backoffMs / 1000}s — ${getEmbeddingHealth().lastError}`);
      if (consecutiveFailures >= 8) {
        console.error('[embed-backbone] 8 consecutive empty batches — quota or backend dead, stopping. Rerun later; progress is persisted.');
        break;
      }
    }

    if (done % 1000 < 100) {
      const rate = done / Math.max((Date.now() - started) / 60000, 0.01);
      console.log(`[embed-backbone] +${done} total, ${rate.toFixed(0)} docs/min, batch ${elapsed}ms`);
    }

    const wait = Math.max(backoffMs, minIntervalMs - elapsed);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
  }

  const c = await coverage();
  console.log(`[embed-backbone] DONE coverage: ${c.embedded}/${c.total} (${((c.embedded / Math.max(c.total, 1)) * 100).toFixed(1)}%), embedded this run: ${done}`);
  process.exit(0);
}

main().catch(err => { console.error(err); process.exit(1); });
