/**
 * v13 post-mortem: batch novelty updates deadlocked in production
 * (Postgres 40P01 — subject 1 FATAL). Locks the three fixes: deterministic
 * lock order (sorted by id), chunked transactions, bounded 40P01 retry.
 */
import { updateSourceNoveltyBatch, type NoveltyBatchClient } from '../../../lib/agent/pipeline-steps/novelty-batch';

function makeClient(alwaysFail = 0): { client: NoveltyBatchClient; updateArgs: string[]; txSizes: number[] } {
  const updateArgs: string[] = [];
  const txSizes: number[] = [];
  let failNextTx = alwaysFail;
  const client: NoveltyBatchClient = {
    source: {
      update: (args: any) => { updateArgs.push(args.where.id); return { id: args.where.id }; },
    },
    $transaction: async (ops: any[]) => {
      txSizes.push(ops.length);
      if (failNextTx > 0) {
        failNextTx--;
        const e: any = new Error('interblocage (deadlock) détecté — 40P01');
        e.code = 'P2034';
        throw e;
      }
      return ops;
    },
  };
  return { client, updateArgs, txSizes };
}

const row = (id: string) => ({ id, year: 2021, citationCount: 1, createdAt: new Date() });

describe('updateSourceNoveltyBatch — deadlock hardening', () => {
  it('orders writes by id and retries 40P01 bounded', async () => {
    const { client, updateArgs, txSizes } = makeClient(1); // first tx deadlocks once
    await updateSourceNoveltyBatch([row('src-z'), row('src-a'), row('src-m')], client);
    const order = updateArgs.map(String);
    // every update op is built in sorted order: a before m before z,
    // never the input order (z, a, m) — same-order lock acquisition
    expect(order[0]).toBe('src-a');
    expect(order.indexOf('src-a')).toBeLessThan(order.indexOf('src-m'));
    expect(order.indexOf('src-m')).toBeLessThan(order.indexOf('src-z'));
    expect(txSizes.length).toBeGreaterThanOrEqual(2); // deadlocked once, retried, succeeded
    expect(Math.max(...txSizes)).toBeLessThanOrEqual(50);
  }, 20000);

  it('chunked: 120 rows produce multiple small transactions', async () => {
    const { client, txSizes } = makeClient(0);
    const rows = Array.from({ length: 120 }, (_, i) => row(`src-${String(i).padStart(3, '0')}`));
    await updateSourceNoveltyBatch(rows, client);
    expect(txSizes.length).toBe(3); // 50 + 50 + 20
    expect(Math.max(...txSizes)).toBe(50);
  }, 20000);

  it('gives up after bounded retries — never an infinite loop', async () => {
    const { client, txSizes } = makeClient(10); // always deadlocks
    await expect(updateSourceNoveltyBatch([row('src-a')], client)).rejects.toThrow();
    expect(txSizes.length).toBeLessThanOrEqual(4); // 1 initial + 3 retries max
  }, 20000);
});
