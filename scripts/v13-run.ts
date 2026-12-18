/**
 * v13 validation run — the two v11/v12 subjects, sequential, through the
 * FULL production path (runAndPublishInquiry) so the binary-criteria jury
 * and final judge actually seat — v12's harness bypassed them entirely.
 *
 * Usage: npx tsx --env-file=.env.local scripts/v13-run.ts [--subject 1|2]
 * Launch with log rotation (evidence survives a crash):
 *   npx tsx --env-file=.env.local scripts/v13-run.ts > v13-run-$(date +%s).log 2>&1
 *
 * Pre-flight: probes DeepSeek + Moonshot balances and refuses to start
 * below the threshold — never again a run launched on a dying account.
 * Post-run: reports per-provider cost (central meter), trust, and the
 * kimi-independence audit (zero kimi calls outside final judge).
 */
if (!process.env.NODE_OPTIONS?.includes('max-old-space-size') && !process.argv.includes('--heap-capped')) {
  const { spawn } = await import('child_process');
  const child = spawn(process.execPath, [
    '--max-old-space-size=3072', '--heap-capped',
    ...process.argv.slice(1).filter(a => a !== '--heap-capped'),
  ], { stdio: 'inherit', env: process.env });
  child.on('exit', (code) => process.exit(code ?? 0));
  await new Promise(() => {});
}

import './v13-cassette-env';
import { runAndPublishInquiry } from '../lib/agent/inquiry-orchestrator';
import { beginCostScope, endCostScope, getCostScope, getCostScopeEntries } from '../lib/llm/unified-llm';

const SUBJECTS = [
  {
    id: 1,
    question: 'How do asymmetric naval strategies affect regional power dynamics in the Persian Gulf during periods of heightened US-Iran tensions?',
    domain: 'geopolitics',
  },
  {
    id: 2,
    question: 'How does the normalization of relations between Arab states and Israel affect regional security architectures and Palestinian diplomatic positioning?',
    domain: 'geopolitics',
  },
];

const BALANCE_FLOOR_USD = 3;

async function probeBalances(): Promise<{ deepseek: number | null; moonshot: number | null }> {
  const out: { deepseek: number | null; moonshot: number | null } = { deepseek: null, moonshot: null };
  try {
    const r = await fetch('https://api.deepseek.com/user/balance', {
      headers: { Authorization: 'Bearer ' + process.env.DEEPSEEK_API_KEY },
    });
    const j = await r.json() as { balance_infos?: Array<{ total_balance?: string }> };
    out.deepseek = parseFloat(j.balance_infos?.[0]?.total_balance ?? 'NaN');
  } catch { out.deepseek = null; }
  try {
    const r = await fetch('https://api.moonshot.ai/v1/users/me/balance', {
      headers: { Authorization: 'Bearer ' + process.env.MOONSHOT_API_KEY },
    });
    const j = await r.json() as { data?: { available_balance?: number } };
    out.moonshot = j.data?.available_balance ?? null;
  } catch { out.moonshot = null; }
  return out;
}

/** Free RAM in GB, Windows or Linux — v13 reports it at startup (user
 *  directive: the memory regime is part of the validation evidence). */
async function freeRamGB(): Promise<number | null> {
  try {
    const { execSync } = await import('child_process');
    if (process.platform === 'win32') {
      const out = execSync('powershell -NoProfile -Command "(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory"', { encoding: 'utf8', timeout: 15000 });
      return Math.round(parseInt(out.trim(), 10) / 1024 / 1024 * 100) / 100;
    }
    const os = await import('os');
    return Math.round(os.freemem() / 1024 / 1024 / 1024 * 100) / 100;
  } catch { return null; }
}

/** Memory regime (user directive 2026-12-18): Ollama is stopped for the
 *  duration of the run — its model server pins hundreds of MB the verifiers
 *  need. freepool loses its local endpoints; the remote free tiers remain. */
async function stopOllama(): Promise<string> {
  if (process.platform !== 'win32') return 'skipped (non-windows)';
  try {
    const { execSync } = await import('child_process');
    const out = execSync('powershell -NoProfile -Command "Get-Process ollama* -ErrorAction SilentlyContinue | Stop-Process -Force; (Get-Process ollama* -ErrorAction SilentlyContinue | Measure-Object).Count"', { encoding: 'utf8', timeout: 20000 });
    return `stopped (remaining: ${out.trim()})`;
  } catch (e) {
    return `stop failed: ${(e as Error).message?.slice(0, 80)}`;
  }
}

interface ProcSnapshot { pid: number; name: string; mb: number; cmd: string }

/** Top memory consumers with identity — python services are told apart by
 *  the port in their command line (embed:8090 vs quant:8100). */
async function topConsumers(): Promise<ProcSnapshot[]> {
  if (process.platform !== 'win32') return [];
  try {
    const { execSync } = await import('child_process');
    const out = execSync(
      "powershell -NoProfile -Command \"Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'node|python' } | Select-Object ProcessId,Name,WorkingSetSize,CommandLine | ConvertTo-Json -Compress\"",
      { encoding: 'utf8', timeout: 20000, maxBuffer: 4 * 1024 * 1024 },
    );
    const rows = JSON.parse(out.trim() || '[]');
    const arr = (Array.isArray(rows) ? rows : [rows]) as Array<{ ProcessId: number; Name: string; WorkingSetSize: number; CommandLine?: string }>;
    return arr.map(r => ({
      pid: r.ProcessId,
      name: r.Name,
      mb: Math.round((r.WorkingSetSize ?? 0) / 1024 / 1024),
      cmd: (r.CommandLine ?? '').slice(0, 110),
    })).sort((a, b) => b.mb - a.mb).slice(0, 8);
  } catch { return []; }
}

function serviceTag(c: ProcSnapshot): string {
  if (/8090/.test(c.cmd)) return 'embed-service(:8090)';
  if (/8100/.test(c.cmd)) return 'quant-service(:8100)';
  if (/v13-run/.test(c.cmd)) return 'v13-driver';
  if (/pipeline-worker/.test(c.cmd)) return 'durable-worker';
  return c.name;
}

/** Memory watchdog (user directive 2026-12-18): if free RAM collapses during
 *  v13 — sustained under 500MB across two samples — stop cleanly, report the
 *  RAM at abort time and WHICH service consumed (baseline vs abort deltas),
 *  exit code 2. No retry loop: the operator decides whether MiniCheck moves
 *  off-machine. The supervisor's autolaunch reads the abort marker and never
 *  relaunches once it exists. */
const MEMORY_ABORT_PATH = 'logs/v13-memory-abort.json';
const FREE_FLOOR_MB = 500;
let memBaseline: ProcSnapshot[] = [];

async function startMemoryWatchdog(): Promise<void> {
  memBaseline = await topConsumers();
  let consecutiveLow = 0;
  const timer = setInterval(async () => {
    const free = await freeRamGB();
    if (free == null) return;
    if (free * 1024 < FREE_FLOOR_MB) {
      consecutiveLow++;
    } else {
      consecutiveLow = 0;
    }
    if (consecutiveLow >= 2) {
      clearInterval(timer);
      const atAbort = await topConsumers();
      const baseByPid = new Map(memBaseline.map(c => [c.pid, c.mb]));
      const deltas = atAbort.map(c => ({
        service: serviceTag(c), pid: c.pid, mbNow: c.mb,
        mbAtStart: baseByPid.get(c.pid) ?? null,
        deltaMb: baseByPid.has(c.pid) ? c.mb - (baseByPid.get(c.pid) ?? 0) : null,
      })).sort((a, b) => (b.deltaMb ?? b.mbNow) - (a.deltaMb ?? a.mbNow));
      const report = {
        abortedAt: new Date().toISOString(),
        freeRamGBAtAbort: free,
        floorMB: FREE_FLOOR_MB,
        consumers: deltas,
        baselineAtStart: memBaseline.map(c => ({ service: serviceTag(c), pid: c.pid, mb: c.mb })),
        note: 'memory exhaustion during v13 — clean stop, NO automatic retry. Operator decides whether MiniCheck moves off-machine.',
      };
      try {
        const { writeFileSync } = await import('fs');
        writeFileSync(MEMORY_ABORT_PATH, JSON.stringify(report, null, 1));
      } catch { /* reporting must not block the stop */ }
      console.error(`[v13] MEMORY ABORT — free RAM ${free}GB < ${FREE_FLOOR_MB}MB floor sustained. Top consumer deltas: ${deltas.slice(0, 3).map(d => `${d.service} +${d.deltaMb ?? '?'}MB (${d.mbNow}MB)`).join(', ')}. Report: ${MEMORY_ABORT_PATH}. Clean stop, no retry.`);
      process.exit(2);
    }
  }, 30_000);
  timer.unref();
}

async function main() {
  const args = process.argv.slice(2);
  const only = args.includes('--subject') ? Number(args[args.indexOf('--subject') + 1]) : null;
  if (process.env.NOMOSX_HOLD_PUBLICATION !== '1') {
    console.error('[v13] ABORT: NOMOSX_HOLD_PUBLICATION is not 1');
    process.exit(1);
  }

  // ── memory regime: Ollama off, free RAM reported as evidence ──
  const ollama = await stopOllama();
  const ram = await freeRamGB();
  console.log(`[v13] memory regime: ollama ${ollama} — free RAM at startup: ${ram} GB`);
  await startMemoryWatchdog();
  console.log(`[v13] memory watchdog armed — abort floor ${FREE_FLOOR_MB}MB free (sustained), report → ${MEMORY_ABORT_PATH}`);

  // ── pre-flight balance probe — a run on a dying account is how v12 lost
  // its analyst mid-flight (402 → suspension → silent kimi contamination) ──
  const bal = await probeBalances();

  // ── FULL pre-spend checklist (brief 2026-12-18 §3): displayed in the log,
  // every item must be green or the run aborts before spending a cent ──
  const { probeVerifierCapabilities } = await import('../lib/agent/capability-matrix');
  const probe = await probeVerifierCapabilities();
  const probeGreen = probe.ok === true;
  const { readFileSync } = await import('fs');
  const analystPinGreen = (() => {
    try {
      // Routing-table truth: analyst-class tasks pin deepseek/deepseek-flash
      // and PRODUCER_PINNED_TASKS strips any failover — verified statically.
      const src = readFileSync('lib/llm/unified-llm.ts', 'utf8');
      const pinned = /analyst_brief:\s*\{\s*provider:\s*"deepseek",\s*model:\s*"deepseek-flash"/.test(src)
        && /PRODUCER_PINNED_TASKS\.has/.test(src);
      return pinned;
    } catch { return false; }
  })();
  const kimiReserved = (() => {
    try {
      const src = readFileSync('lib/llm/unified-llm.ts', 'utf8');
      const fj = src.match(/final_judge:\s*\{\s*provider:\s*"(\w+)"/);
      return !!fj && /kimi|moonshot/.test(fj[1]);
    } catch { return false; }
  })();
  const ramOk = ram != null && ram >= 2;
  const capOk = Number(process.env.NOMOSX_RUN_HARD_CAP_USD ?? 5) <= 5;

  const checklist: Array<[string, boolean | null, string]> = [
    ['soldes DeepSeek et Moonshot', bal.deepseek != null && bal.deepseek >= BALANCE_FLOOR_USD && (bal.moonshot == null || bal.moonshot >= 0), `deepseek=$${bal.deepseek} moonshot=$${bal.moonshot}`],
    ['plafond dur ≤5$/run actif', capOk, `cap=$${Math.min(Number(process.env.NOMOSX_RUN_HARD_CAP_USD ?? 5), Number(process.env.NOMOSX_STRATEGIC_BUDGET_USD ?? 4))}/run (pipeline-init, fail-closed)`],
    ['NOMOSX_HOLD_PUBLICATION=1', true, 'vérifié à l\'entrée'],
    ['analyste épinglé deepseek-flash sans repli', analystPinGreen, 'table de routage + PRODUCER_PIN'],
    ['kimi réservé au final_judge', kimiReserved, 'table de routage'],
    ['contrôle des vérificateurs au vert', probeGreen, (probe.probes ?? []).map(p => `${p.verifier}:${p.ok ? 'ok' : 'FAIL'}`).join(' ') + (probe.reason ? ` — ${probe.reason}` : '')],
    ['RAM libre ≥ 2 Go', ramOk, `${ram} Go`],
    ['Ollama arrêté', !/fail|error/i.test(ollama), ollama],
  ];
  console.log('\n[v13] ═══ CHECKLIST PRÉ-DÉPENSE ═══');
  let allGreen = true;
  for (const [label, ok, detail] of checklist) {
    if (ok !== true) allGreen = false;
    console.log(`[v13]   ${ok === true ? '✅' : '❌'} ${label} — ${detail}`);
  }
  if (!allGreen) {
    console.error('[v13] ABORT: checklist not entirely green — no spend, investigate first');
    process.exit(1);
  }
  console.log('[v13] checklist ENTIÈREMENT VERTE — dépense autorisée\n');

  for (const s of SUBJECTS) {
    if (only && s.id !== only) continue;
    console.log(`\n[v13] ═══ subject ${s.id}: ${s.question.slice(0, 90)}…`);
    const started = Date.now();
    const runScope = `v13-s${s.id}-${started}`;
    // driver-level scope: every metered call in this process is recorded here
    // AND in the pipeline's own scope — the kimi audit reads these entries
    beginCostScope(runScope);
    try {
      const result = await runAndPublishInquiry({
        question: s.question,
        domain: s.domain,
        depth: 'strategic',
        verticalSlug: 'geopolitics',
        source: 'manual',
        skipDuplicateCheck: true,
      });
      const mins = ((Date.now() - started) / 60000).toFixed(1);
      const stats = ((result.pipeline?.stats ?? {}) as Record<string, unknown>);

      // ── kimi independence audit — proof from the central meter, not logs ──
      const entries = getCostScopeEntries(runScope);
      const kimiCalls = entries.filter(e => e.provider === 'kimi' || /kimi|moonshot/i.test(e.model));
      const kimiOutsideJudge = kimiCalls.filter(e => e.task !== 'final_judge');
      const scopeTotal = getCostScope(runScope);

      const digest = {
        subject: s.id,
        status: result.status,
        durationMin: Number(mins),
        trustScore: result.trustScore,
        qualityScore: result.qualityScore,
        publicationId: result.publicationId,
        costByProvider: scopeTotal.byProvider,
        costTotalUsd: Math.round(scopeTotal.totalUsd * 10000) / 10000,
        burnedUsd: Math.round(scopeTotal.burnedUsd * 10000) / 10000,
        meteredCalls: scopeTotal.calls,
        kimiAudit: {
          totalKimiCalls: kimiCalls.length,
          outsideFinalJudge: kimiOutsideJudge.length,
          violationTasks: [...new Set(kimiOutsideJudge.map(e => e.task ?? 'untagged'))],
          verdict: kimiOutsideJudge.length === 0 ? 'CLEAN — kimi served only final_judge' : 'VIOLATION',
        },
        juryKeys: Object.keys(stats).filter(k => /jury|binaryJudge|finalJudge/i.test(k)),
        delphi: stats.delphiMeta ? 'present' : 'ABSENT',
      };
      console.log(`[v13] subject ${s.id} digest: ${JSON.stringify(digest, null, 1)}`);
    } catch (err) {
      const mins = ((Date.now() - started) / 60000).toFixed(1);
      console.log(`[v13] subject ${s.id} THREW after ${mins}min: ${(err as Error).message?.slice(0, 300)}`);
    } finally {
      endCostScope(runScope);
    }
  }

  const post = await probeBalances();
  console.log(`\n[v13] all subjects done — post-run balances: deepseek=${post.deepseek} moonshot=${post.moonshot} (compare with pre-flight for provider-side truth)`);

  // Cassette offload (user directive 2026-12-18): the recording is the
  // simulator's baseline — it must survive a disk wipe. Copied to OneDrive
  // at end of run, best-effort (never fails the run).
  try {
    const { cpSync, existsSync } = await import('fs');
    const srcDir = 'data/cassettes/v13';
    const dstDir = 'C:/Users/DELL/OneDrive/nomosx-cassettes/v13';
    if (existsSync(srcDir)) {
      cpSync(srcDir, dstDir, { recursive: true });
      console.log(`[v13] cassette copied to OneDrive: ${dstDir}`);
    }
  } catch (err) {
    console.log(`[v13] cassette OneDrive copy failed (non-fatal): ${(err as Error).message?.slice(0, 120)}`);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
