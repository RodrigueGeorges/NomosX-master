/**
 * Index-refresh enqueue — one weekly durable Job row, idempotent per ISO week.
 * The cron route enqueues; the durable worker executes (lib/index/refresh.ts).
 * Priority 8 (low): a refresh never starves a radar cycle.
 */
import { prisma } from '@/lib/db';

export const INDEX_REFRESH_JOB_TYPE = 'index_refresh';

function weekStamp(d = new Date()): string {
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function indexRefreshKey(): string {
  return `index_refresh:weekly:${weekStamp()}`;
}

export async function enqueueIndexRefresh(db: any = prisma): Promise<{ enqueued: boolean; jobId: string; reason?: string }> {
  const key = indexRefreshKey();
  const existing = await db.job.findUnique({ where: { idempotencyKey: key } });
  if (existing && ['PENDING', 'RUNNING'].includes(existing.status)) {
    return { enqueued: false, jobId: existing.id, reason: 'already_queued' };
  }
  if (existing?.status === 'COMPLETED') {
    return { enqueued: false, jobId: existing.id, reason: 'already_done' };
  }
  if (existing) {
    const job = await db.job.update({
      where: { id: existing.id },
      data: {
        status: 'PENDING',
        attempts: 0,
        lastError: null,
        result: null,
        startedAt: null,
        finishedAt: null,
        lockedUntil: null,
        lockedBy: null,
        scheduledFor: new Date(),
      },
    });
    return { enqueued: true, jobId: job.id };
  }
  const job = await db.job.create({
    data: {
      type: INDEX_REFRESH_JOB_TYPE,
      payload: {},
      correlationId: key,
      idempotencyKey: key,
      priority: 8,
      scheduledFor: new Date(),
    },
  });
  return { enqueued: true, jobId: job.id };
}
