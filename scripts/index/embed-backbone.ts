/* eslint-disable no-console */
/**
 * Backbone embedding driver — continuous, throttled, resume-safe.
 *
 * embedBatchDetailed fires up to 5 concurrent batch requests, which blows
 * the per-minute embedding quota instantly. This driver embeds exactly one
 * batch of 100 sources per iteration (one HTTP request), paced to a
 * requests-per-minute budget, with exponential backoff on failure.
 *
 * Resume-safe by construction: only rows whose embeddingModel differs from
 * the active model (or whose embeddings are missing) are selected, so a
 * restarted process continues where the previous one stopped.
 *
 *   EMBEDDING_BACKEND=google node --env-file=.env.local --import tsx scripts/index/embed-backbone.ts [--rpm 80] [--max 100000] [--stats-only]
 */
import { prisma } from '../../lib/db';
import { embedSourcesBatch, activeEmbeddingModel, getEmbeddingStats } from '../../lib/agent/semantic-engine';

function arg(flag: string, dflt: number): number {
  const i = process.argv.indexOf(flag);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
}

async function main() {
  const rpm = arg('--rpm', 80);
  const max = arg('--max', 1000000);
  const model = activeEmbeddingModel();
  console.log(`[embed-backbone] model=${model} rpm=${rpm} max=${max}`);
  if (model === 'none') { console.error('[embed-backbone] no embedding backend available — aborting'); process.exit(1); }

  const stats0 = await getEmbeddingStats();
  console.log(`[embed-backbone] coverage: ${stats0.embedded}/${stats0.total} (${(stats0.coverage * 100).toFixed(1)}%)`);
  if (process.argv.includes('--stats-only')) process.exit(0);

  const minIntervalMs = 60000 / rpm;
  let done = 0;
  let consecutiveFailures = 0;
  let backoffMs = 0;
  const started = Date.now();

  for (;;) {
    if (done >= max) { console.log(`[embed-backbone] reached --max ${max}`); break; }

    // Candidates: missing vectors or embedded with a different model.
    // Abstract-bearing rows first — they carry the most retrieval value.
    const rows = await prisma.source.findMany({
      where: {
        deletedAt: null,
        OR: [
          { embeddings: { isEmpty: true } },
          { embeddingModel: { not: model } },
        ],
      },
      select: { id: true },
      take: 100,
      orderBy: [{ qualityScore: 'desc' }, { createdAt: 'desc' }],
    });
    if (rows.length === 0) { console.log('[embed-backbone] nothing left to embed'); break; }

    const t0 = Date.now();
    const result = await embedSourcesBatch(rows.map(r => r.id));
    const elapsed = Date.now() - t0;
    done += result.embedded;

    if (result.embedded > 0) {
      consecutiveFailures = 0;
      backoffMs = 0;
    } else {
      consecutiveFailures++;
      backoffMs = Math.min((backoffMs || 5000) * 2, 300000);
      console.warn(`[embed-backbone] batch produced 0 embeddings (fail ${consecutiveFailures}) — backoff ${backoffMs / 1000}s`);
      if (consecutiveFailures >= 8) {
        console.error('[embed-backbone] 8 consecutive empty batches — quota or backend dead, stopping. Rerun later; progress is persisted.');
        break;
      }
    }

    if (done % 1000 < 100) {
      const rate = done / ((Date.now() - started) / 60000);
      console.log(`[embed-backbone] +${done} total, ${rate.toFixed(0)} docs/min, batch ${elapsed}ms`);
    }

    const wait = Math.max(backoffMs, minIntervalMs - elapsed);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
  }

  const stats = await getEmbeddingStats();
  console.log(`[embed-backbone] DONE coverage: ${stats.embedded}/${stats.total} (${(stats.coverage * 100).toFixed(1)}%), embedded this run: ${done}`);
  process.exit(0);
}

main().catch(err => { console.error(err); process.exit(1); });
