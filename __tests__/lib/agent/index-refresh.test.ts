import { REFRESH_STEPS, runIndexRefresh, lastSuccess } from '@/lib/index/refresh';
import { enqueueIndexRefresh, indexRefreshKey, INDEX_REFRESH_JOB_TYPE } from '@/lib/index/refresh-queue';

jest.mock('@/lib/db', () => ({ prisma: {} }));

describe('index refresh steps', () => {
  it('runs the runbook order: OAI → RePEc → sitemaps → ECB → reembed', () => {
    expect(REFRESH_STEPS.map(s => s.source)).toEqual(['oai', 'repec', 'sitemaps', 'ecb-speeches', 'reembed']);
  });
  it('passes the last-success date as the incremental window', () => {
    const oai = REFRESH_STEPS.find(s => s.source === 'oai')!;
    expect(oai.args('2026-11-01')).toEqual(['--from', '2026-11-01']);
    expect(REFRESH_STEPS.find(s => s.source === 'ecb-speeches')!.args('2026-10-01')).toContain('2026-10-01');
    // first run falls back to a bounded default window, never full history
    expect(oai.args(null)![1]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('runIndexRefresh', () => {
  const makePrisma = () => ({
    agentAuditLog: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
  });
  it('isolates failures: a dead source does not stop the others and every step is audited', async () => {
    const prisma = makePrisma();
    const steps = [
      { source: 'good', script: 'x', args: () => [], defaultSinceDays: 1 },
      { source: 'bad', script: 'x', args: () => [], defaultSinceDays: 1 },
      { source: 'good2', script: 'x', args: () => [], defaultSinceDays: 1 },
    ];
    // Inject the runner: good/bad/good2 outcomes simulated by monkey-patching runRefreshStep through steps
    const { runIndexRefresh: run } = await import('@/lib/index/refresh');
    const results: any[] = [];
    // simple stub: run with a custom spawn-free path — use the test seam
    const out = await run({
      prisma, cwd: process.cwd(), steps: steps as any, log: () => {},
      // @ts-expect-error test seam
      _runner: async (step: any) => ({ source: step.source, ok: step.source !== 'bad', durationMs: 1, output: '', error: step.source === 'bad' ? 'exit code 1' : undefined }),
    });
    expect(out.results.map((r: any) => r.source)).toEqual(['good', 'bad', 'good2']);
    expect(out.totals).toEqual({ ok: 2, failed: 1 });
    const actions = prisma.agentAuditLog.create.mock.calls.map(c => c[0].data.action);
    expect(actions).toEqual(['SOURCE_OK', 'SOURCE_FAILED', 'SOURCE_OK']);
  });
  it('reads last success per source as an ISO date', async () => {
    const prisma = { agentAuditLog: { findFirst: jest.fn().mockResolvedValue({ timestamp: new Date('2026-11-15T10:00:00Z') }) } };
    expect(await lastSuccess(prisma, 'oai')).toBe('2026-11-15');
    expect(prisma.agentAuditLog.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ agent: 'index_refresh', action: 'SOURCE_OK', resource: 'oai' }) }));
  });
});

describe('enqueueIndexRefresh', () => {
  it('dedupes per ISO week and uses the durable job type', async () => {
    expect(indexRefreshKey()).toMatch(/^index_refresh:weekly:\d{4}-W\d{2}$/);
    const db = { job: { findUnique: jest.fn().mockResolvedValue({ id: 'j1', status: 'RUNNING' }) } };
    const res = await enqueueIndexRefresh(db);
    expect(res).toEqual({ enqueued: false, jobId: 'j1', reason: 'already_queued' });
    const db2 = { job: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 'j2' }) } };
    const res2 = await enqueueIndexRefresh(db2);
    expect(res2.enqueued).toBe(true);
    expect(db2.job.create.mock.calls[0][0].data.type).toBe(INDEX_REFRESH_JOB_TYPE);
    expect(db2.job.create.mock.calls[0][0].data.priority).toBe(8);
  });
});
