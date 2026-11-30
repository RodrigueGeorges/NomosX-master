/**
 * NomosX durable pipeline worker.
 *
 * Long-running process that executes queued Jobs (think-tank cycles, StudioX
 * pipelines) against Postgres. Deploy on any always-on host with DATABASE_URL
 * and the LLM/provider env vars — it does NOT need to run on Netlify.
 *
 * Usage:
 *   npx tsx --env-file=.env.local scripts/pipeline-worker.ts            # loop
 *   npx tsx --env-file=.env.local scripts/pipeline-worker.ts --once     # one pass
 *   npx tsx --env-file=.env.local scripts/pipeline-worker.ts --max-jobs=2
 *
 * Flags:
 *   --once            exit after the first empty poll
 *   --poll-ms=N       idle poll interval (default 10000)
 *   --max-jobs=N      exit after N jobs
 *   --worker-id=ID    override worker identity
 *   --health-port=N   serve /health + /metrics on 0.0.0.0:N (Railway/Fly/VPS
 *                     healthchecks; also honors the PORT env var when set)
 */

import { runWorkerLoop, getActiveJob, cancelActiveJob, assertWorkerMemoryLimits } from '../lib/worker/durable-worker';
import { prisma } from '../lib/db';

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.split('=')[1];
}

// Graceful shutdown: on deploy/restart SIGTERM, release the active job's lock
// so the replacement worker reclaims it in seconds instead of waiting out the
// 15min TTL — and log memory so restarts have a post-mortem (a cgroup OOM
// SIGKILL logs nothing; a SIGTERM we can catch).
function installShutdownHandlers(): void {
  const onSignal = (sig: string) => {
    cancelActiveJob(sig);
    const mem = process.memoryUsage();
    const job = getActiveJob();
    console.log(
      `[pipeline-worker] ${sig} — rss=${Math.round(mem.rss / 1e6)}MB heap=${Math.round(mem.heapUsed / 1e6)}/${Math.round(mem.heapTotal / 1e6)}MB activeJob=${job?.id ?? 'none'}`
    );
    void (async () => {
      try {
        if (job) {
          await prisma.job.updateMany({
            where: { id: job.id, status: 'RUNNING', lockedBy: job.workerId },
            // 'graceful_shutdown' marker: the next worker treats this reclaim
            // as a deploy (free) rather than a crash (consumes the poison-job
            // reclaims budget). Cleared on claim.
            data: { lockedUntil: new Date(), lastError: 'graceful_shutdown' },
          });
        }
      } catch {
        // shutting down anyway
      } finally {
        process.exit(0);
      }
    })();
    // Hard cap: never let a stuck DB write hold the shutdown.
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => onSignal('SIGTERM'));
  process.on('SIGINT', () => onSignal('SIGINT'));

  // Crash diagnostics — a silent killer (unhandled rejection, uncaught throw)
  // was invisible in the last post-mortem; log it before the process dies.
  process.on('unhandledRejection', (reason) => {
    console.error('[pipeline-worker] UNHANDLED_REJECTION:', reason);
    cancelActiveJob('Unhandled rejection');
    process.exit(1);
  });
  process.on('uncaughtException', (err) => {
    console.error('[pipeline-worker] UNCAUGHT_EXCEPTION:', err);
    cancelActiveJob('Uncaught exception');
    process.exit(1);
  });
}

async function main() {
  installShutdownHandlers();

  // Startup resource probe — we cannot see container kills (SIGKILL logs
  // nothing), so log the actual memory ceiling and Node's view of the world.
  // v8.getHeapStatistics().heap_size_limit is what Node will die trying to
  // exceed; cgroup memory.max is what the KERNEL will SIGKILL us at.
  try {
    const { promises: fs } = await import('fs');
    const v8 = await import('v8');
    const os = await import('os');
    const cgroupLimit = await fs.readFile('/sys/fs/cgroup/memory.max', 'utf8')
      .then((s) => s.trim())
      .catch(() => fs.readFile('/sys/fs/cgroup/memory/memory.limit_in_bytes', 'utf8').then((s) => s.trim()))
      .catch(() => 'unreadable');
    console.log(
      `[pipeline-worker] resources — cgroup_mem_max=${cgroupLimit} ` +
      `heap_limit=${Math.round(v8.getHeapStatistics().heap_size_limit / 1e6)}MB ` +
      `totalmem=${Math.round(os.totalmem() / 1e6)}MB cpus=${os.cpus().length}`
    );
    if (process.platform === 'linux' && process.env.NODE_ENV === 'production') {
      assertWorkerMemoryLimits(v8.getHeapStatistics().heap_size_limit, cgroupLimit);
    }
  } catch (err) { /* probe is best-effort */
    if (process.platform === 'linux' && process.env.NODE_ENV === 'production') throw err;
  }

  const once = process.argv.includes('--once');
  const pollMs = Number(arg('poll-ms') ?? 10_000);
  const maxJobs = Number(arg('max-jobs') ?? 0);
  const workerId = arg('worker-id');

  // Optional liveness endpoint — always-on platforms (Railway, Fly, Render,
  // a VM behind systemd) probe a port to know the loop is alive. The worker
  // is functional without it; this only affects platform health reporting.
  const healthPort = Number(arg('health-port') ?? process.env.PORT ?? 0);
  if (healthPort > 0) {
    const startedAt = Date.now();
    const { createServer } = await import('http');
    createServer((req, res) => {
      if (req.url === '/health' || req.url === '/') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, workerId: workerId ?? null, uptimeSec: Math.round((Date.now() - startedAt) / 1000) }));
      } else {
        res.writeHead(404); res.end();
      }
    }).listen(healthPort, '0.0.0.0', () => {
      console.log(`[pipeline-worker] health endpoint on :${healthPort}`);
    });
  }

  const { registerAllJobHandlers } = await import('../lib/worker/job-handlers');
  registerAllJobHandlers();

  // Orphan reap (single-worker deployment): every pipelineRun still RUNNING
  // at process start belongs to a worker that died — deploy SIGKILL, crash,
  // OOM. Its deadline enforcement died with it, so the row would stay RUNNING
  // forever, blocking the DUPLICATE-RUN guard and hiding the spend. Mark it
  // FAILED so the cycle can re-dispatch the subject.
  try {
    const reaped = await prisma.pipelineRun.updateMany({
      where: { status: 'RUNNING' },
      data: { status: 'FAILED', error: 'interrupted: worker restart — reaped at boot (deploy/crash)' },
    });
    if (reaped.count > 0) {
      console.log(`[pipeline-worker] reaped ${reaped.count} orphaned RUNNING pipeline run(s)`);
    }
  } catch (err) {
    console.warn('[pipeline-worker] orphan reap failed (continuing):', err);
  }

  // Temporal orchestration (opt-in): when TEMPORAL_ENABLED=1, poll the Cloud
  // task queue in-process alongside the PG job loop — each claims its own
  // queue, no double execution. Signal management stays with this process's
  // handlers; a Temporal failure is logged but never kills the PG loop.
  if (process.env.TEMPORAL_ENABLED === '1') {
    void import('../lib/temporal/worker')
      .then((m) => m.startTemporalWorker({ manageSignals: false }))
      .then((handle) => handle.done)
      .catch((err) => console.error('[pipeline-worker] temporal worker exited:', err));
  }

  const processed = await runWorkerLoop({ workerId, pollMs, maxJobs, once });
  process.exit(processed >= 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('[pipeline-worker] fatal:', err);
  process.exit(1);
});
