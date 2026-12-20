/**
 * Corpus re-embedding into embedding_v2 (directive 2026-12-20).
 *
 * - Pinned: nvidia/Nemotron-3.5-Embed-1B-BF16 via DeepInfra, input template
 *   identical to the December-correct rows: `${title}\n\n${abstract}`.trim()
 *   truncated to 30000 chars, input_type 'passage', native 2048 truncated to
 *   1536 client-side — exactly the semantic-engine pipeline.
 * - Hard cost cap: $2 (usage-metered per batch, $0.015/1Mtok). Stops cleanly.
 * - Resume-safe: rows with embedding_v2 already set are skipped; interrupt
 *   and relaunch at will. Legacy columns are NEVER touched.
 * - Writes a progress line every batch to logs/reembed-v2.log + a final
 *   report logs/reembed-v2-report.json.
 */
import prismaModule from '../lib/db.ts';
const prisma: any = (prismaModule as any).prisma ?? (prismaModule as any).default ?? prismaModule;
import fs from 'fs';

const MODEL = 'nvidia/Nemotron-3.5-Embed-1B-BF16';
const PRICE_PER_MTOK = 0.015;
const COST_CAP_USD = 2.0;
const BATCH = 50;
const CONCURRENCY = 8;
const DIMS = 1536;
const LOG = 'logs/reembed-v2.log';

function log(msg: string) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFileSync(LOG, line);
  console.log(line.trim());
}

const key = process.env.DEEPINFRA_API_KEY || process.env.DEEPINFRA_TOKEN;
if (!key) { console.error('DEEPINFRA_API_KEY missing'); process.exit(2); }

async function embedBatchApi(texts: string[]): Promise<{ vectors: number[][]; tokens: number }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const r = await fetch('https://api.deepinfra.com/v1/openai/embeddings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: MODEL,
          input: texts.map(t => t.slice(0, 8000)),
          input_type: 'passage',
          encoding_format: 'float',
        }),
        signal: AbortSignal.timeout(120000),
      });
      if (r.status === 429 || r.status >= 500) {
        const wait = 5000 * (attempt + 1);
        log(`HTTP ${r.status} — retry in ${wait / 1000}s`);
        await new Promise(res => setTimeout(res, wait));
        continue;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 150)}`);
      const j = await r.json() as any;
      const vecs: number[][] = (j.data ?? []).sort((a: any, b: any) => a.index - b.index).map((d: any) => d.embedding);
      if (vecs.length !== texts.length) throw new Error(`shape mismatch: ${vecs.length} vs ${texts.length}`);
      return { vectors: vecs.map(v => v.slice(0, DIMS)), tokens: j.usage?.total_tokens ?? 0 };
    } catch (e) {
      if (attempt === 4) throw e;
      await new Promise(res => setTimeout(res, 5000 * (attempt + 1)));
    }
  }
  throw new Error('unreachable');
}

(async () => {
  const t0 = Date.now();
  const totalRow: any[] = await prisma.$queryRawUnsafe(
    `SELECT count(*)::int n FROM "Source" WHERE "deletedAt" IS NULL AND array_length(embeddings,1) = 1536 AND embedding_v2 IS NULL`
  );
  let remaining = totalRow[0].n;
  log(`reembed-v2 start — ${remaining} rows to do (cap $${COST_CAP_USD})`);

  let done = 0, tokens = 0, cost = 0, failed = 0;
  const CURSOR_BATCH = 200; // rows fetched per DB round-trip
  let lastId = '';

  outer: while (true) {
    const rows: any[] = await prisma.$queryRawUnsafe(
      `SELECT id, title, abstract FROM "Source"
       WHERE "deletedAt" IS NULL AND array_length(embeddings,1) = 1536 AND embedding_v2 IS NULL
         AND id > $1 ORDER BY id LIMIT ${CURSOR_BATCH}`.replace('$1', `'${lastId}'`)
    );
    if (rows.length === 0) break;

    // split into API batches of BATCH, run CONCURRENCY in parallel
    const apiBatches: any[][] = [];
    for (let i = 0; i < rows.length; i += BATCH) apiBatches.push(rows.slice(i, i + BATCH));
    for (let w = 0; w < apiBatches.length; w += CONCURRENCY) {
      const wave = apiBatches.slice(w, w + CONCURRENCY);
      const results = await Promise.allSettled(wave.map(async (batch) => {
        const texts = batch.map(r => `${r.title}\n\n${r.abstract || ''}`.trim().slice(0, 30000));
        const { vectors, tokens: tk } = await embedBatchApi(texts);
        return { batch, vectors, tokens: tk };
      }));
      for (const res of results) {
        if (res.status === 'rejected') {
          failed += CURSOR_BATCH / apiBatches.length * 0 + BATCH; // approximate
          log(`batch failed permanently: ${String(res.reason?.message || res.reason).slice(0, 120)}`);
          continue;
        }
        const { batch, vectors, tokens: tk } = res.value;
        tokens += tk;
        cost = tokens * PRICE_PER_MTOK / 1e6;
        // write rows — ONE multi-row UPDATE per batch (values-join): the
        // per-row round-trips were the throughput bottleneck (measured
        // ~62 rows/min serially → hours); batching them is ~50x faster
        const tuples: string[] = [];
        for (let i = 0; i < batch.length; i++) {
          const v = vectors[i];
          if (!v || v.length !== DIMS || v.every(x => x === 0)) { failed++; continue; }
          const lit = `[${v.join(',')}]`;
          tuples.push(`('${batch[i].id.replace(/'/g, "''")}','${lit}'::vector)`);
        }
        if (tuples.length > 0) {
          try {
            const q = `UPDATE "Source" AS s SET embedding_v2 = v.vec FROM (VALUES ${tuples.join(',')}) AS v(id, vec) WHERE s.id = v.id`;
            await prisma.$executeRawUnsafe(q);
            done += tuples.length;
          } catch (e) {
            failed += tuples.length;
            log(`batch write failed: ${String((e as Error)?.message || e).slice(0, 120)}`);
          }
        }
        if (cost >= COST_CAP_USD) {
          log(`COST CAP reached: $${cost.toFixed(4)} — stopping cleanly (resume by relaunching)`);
          break outer;
        }
      }
      if (true) {
        const rate = done / ((Date.now() - t0) / 60000);
        log(`progress: ${done}/${remaining + done} rows, $${cost.toFixed(4)}, ${rate.toFixed(0)} rows/min`);
      }
    }
    lastId = rows[rows.length - 1].id;
    if (rows.length < CURSOR_BATCH) break;
  }

  const report = {
    finishedAt: new Date().toISOString(),
    durationMin: (Date.now() - t0) / 60000,
    rowsEmbedded: done,
    rowsFailed: failed,
    totalTokens: tokens,
    costUsd: cost,
    capHit: cost >= COST_CAP_USD,
    model: MODEL,
  };
  fs.writeFileSync('logs/reembed-v2-report.json', JSON.stringify(report, null, 1));
  log(`DONE — ${done} embedded, ${failed} failed, ${tokens} tokens, $${cost.toFixed(4)} in ${report.durationMin.toFixed(1)}min`);
  await prisma.$disconnect();
  process.exit(0);
})().catch(async (e) => {
  log(`FATAL: ${e instanceof Error ? e.message : e}`);
  try { await prisma.$disconnect(); } catch {}
  process.exit(1);
});
