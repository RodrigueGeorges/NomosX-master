/**
 * Weekly index refresh orchestration — runs every incremental harvester in
 * sequence, isolated per source: one failure never stops the others. Spawns
 * the existing CLI scripts (they own robots/politeness) as child processes,
 * tracks the last-success timestamp per source in AgentAuditLog rows
 * (agent: 'index_refresh', action: 'SOURCE_OK'), and passes it as --from/--since.
 *
 * Manual quarterly sources (OpenAlex snapshot, ParlaMint) are NOT here —
 * see docs/index-runbook.md.
 */
import { spawn } from 'node:child_process';

export interface RefreshStep {
  source: string;
  script: string;
  /** Maps the last-success ISO date to CLI args. */
  args: (since: string | null) => string[];
  /** Fallback window when the source never succeeded. */
  defaultSinceDays: number;
  timeoutMs?: number;
}

export const REFRESH_STEPS: RefreshStep[] = [
  { source: 'oai', script: 'scripts/index/harvest-oai.ts', args: s => ['--from', s ?? daysAgo(30)], defaultSinceDays: 30 },
  { source: 'repec', script: 'scripts/index/harvest-repec.ts', args: () => [], defaultSinceDays: 30 },
  { source: 'sitemaps', script: 'scripts/index/harvest-sitemaps.ts', args: s => ['--since', s ?? daysAgo(7)], defaultSinceDays: 7 },
  { source: 'ecb-speeches', script: 'scripts/index/ingest-ecb-speeches.ts', args: s => ['--since', s ?? daysAgo(40)], defaultSinceDays: 40 },
  // New rows only, bounded: the local model is $0 but CPU-bound — deep backlog
  // is a separate batch job, not the weekly tick.
  { source: 'reembed', script: 'scripts/reembed-sources.ts', args: () => ['--max', '2000'], defaultSinceDays: 0 },
];

function daysAgo(n: number): string {
  return new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
}

export interface StepResult {
  source: string;
  ok: boolean;
  durationMs: number;
  output: string; // tail of stdout+stderr
  error?: string;
}

/** Spawn one harvester script with tsx; never throws — errors are captured. */
export async function runRefreshStep(step: RefreshStep, since: string | null, cwd: string): Promise<StepResult> {
  const started = Date.now();
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['--import', 'tsx', step.script, ...step.args(since)], {
      cwd,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: step.timeoutMs ?? 30 * 60_000,
    });
    let out = '';
    child.stdout.on('data', d => { out = (out + d).slice(-8000); });
    child.stderr.on('data', d => { out = (out + d).slice(-8000); });
    child.on('error', err => resolve({ source: step.source, ok: false, durationMs: Date.now() - started, output: out, error: err.message }));
    child.on('close', code => resolve({
      source: step.source, ok: code === 0, durationMs: Date.now() - started, output: out,
      error: code === 0 ? undefined : `exit code ${code}`,
    }));
  });
}

/** ISO date of the last successful refresh for one source, or null. */
export async function lastSuccess(prisma: any, source: string): Promise<string | null> {
  const row = await prisma.agentAuditLog.findFirst({
    where: { agent: 'index_refresh', action: 'SOURCE_OK', resource: source },
    orderBy: { timestamp: 'desc' },
    select: { timestamp: true },
  });
  return row ? row.timestamp.toISOString().slice(0, 10) : null;
}

/** Full weekly pass. Steps run in sequence; all results are audited. */
export async function runIndexRefresh(opts: { prisma: any; cwd: string; steps?: RefreshStep[]; log?: (msg: string) => void; _runner?: typeof runRefreshStep }): Promise<{ results: StepResult[]; totals: { ok: number; failed: number } }> {
  const { prisma, cwd } = opts;
  const steps = opts.steps ?? REFRESH_STEPS;
  const log = opts.log ?? (() => {});
  const results: StepResult[] = [];
  for (const step of steps) {
    const since = await lastSuccess(prisma, step.source);
    log(`[index-refresh] ${step.source}: starting (since ${since ?? 'default window'})`);
    const runner = opts._runner ?? runRefreshStep;
    const result = await runner(step, since, cwd);
    results.push(result);
    await prisma.agentAuditLog.create({
      data: {
        agent: 'index_refresh',
        action: result.ok ? 'SOURCE_OK' : 'SOURCE_FAILED',
        resource: step.source,
        metadata: JSON.stringify({ durationMs: result.durationMs, error: result.error, outputTail: result.output.slice(-500) }),
      },
    }).catch((e: Error) => log(`[index-refresh] audit write failed: ${e.message}`));
    log(`[index-refresh] ${step.source}: ${result.ok ? 'ok' : `FAILED (${result.error})`} in ${Math.round(result.durationMs / 1000)}s`);
  }
  const failed = results.filter(r => !r.ok).length;
  return { results, totals: { ok: results.length - failed, failed } };
}
