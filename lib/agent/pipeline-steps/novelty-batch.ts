/**
 * Novelty-score batch writer — extracted into its own module so the deadlock
 * hardening is testable without pulling the whole public-ops dependency tree.
 *
 * v13 post-mortem (2026-12-21): the batch transaction DEADLOCKED in
 * production (Postgres 40P01, subject 1 FATAL at 11.7min). Root causes:
 * concurrent callers updated overlapping rows in findMany-order (arbitrary),
 * so two transactions acquired the same row locks in opposite order; and one
 * giant transaction held its locks long enough to collide with everything.
 * Fixes: deterministic lock order (sorted by id — every transaction acquires
 * in the same order, deadlocks impossible by construction), small chunked
 * transactions, bounded 40P01 retry with jitter.
 */
import { prisma } from '../../db';
import { scoreNovelty } from '../../score';

const CHUNK = 50;
const MAX_DEADLOCK_RETRIES = 3;

/** Minimal client shape — injectable for tests (ESM module mocking of the
 *  prisma singleton is fragile; a parameter never lies). */
export interface NoveltyBatchClient {
  source: { update: (args: any) => any };
  $transaction: (ops: any[]) => Promise<any>;
}

export async function updateSourceNoveltyBatch(
  sources: Array<{ id: string; year: number | null; citationCount: number | null; createdAt: Date }>,
  client: NoveltyBatchClient = prisma as unknown as NoveltyBatchClient,
): Promise<number> {
  if (sources.length === 0) return 0;
  const sorted = [...sources].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let updated = 0;
  for (let i = 0; i < sorted.length; i += CHUNK) {
    const chunk = sorted.slice(i, i + CHUNK);
    const updateOps = chunk.map(source =>
      client.source.update({
        where: { id: source.id },
        data: {
          noveltyScore: scoreNovelty({
            year: source.year,
            citationCount: source.citationCount,
            createdAt: source.createdAt,
          }),
        },
      }),
    );
    for (let attempt = 0; ; attempt++) {
      try {
        await client.$transaction(updateOps);
        updated += chunk.length;
        break;
      } catch (txErr: any) {
        const isDeadlock = txErr?.code === 'P2034' || /40P01|deadlock/i.test(String(txErr?.message ?? txErr));
        if (isDeadlock && attempt < MAX_DEADLOCK_RETRIES) {
          const wait = 150 * (attempt + 1) + Math.floor(Math.random() * 200);
          console.warn(`[INDEX] deadlock on novelty chunk ${i / CHUNK + 1} — retry ${attempt + 1}/${MAX_DEADLOCK_RETRIES} in ${wait}ms`);
          await new Promise(r => setTimeout(r, wait));
          continue;
        }
        throw txErr;
      }
    }
  }
  return updated;
}
