/**
 * v13 validation run — the two v11/v12 subjects, sequential, through the
 * FULL production path (runAndPublishInquiry) so the binary-criteria jury
 * and final judge actually seat — v12's harness bypassed them entirely.
 *
 * Usage: npx tsx --env-file=.env.local scripts/v13-run.ts [--subject 1|2]
 * Launch with log rotation (evidence survives a crash):
 *   npx tsx --env-file=.env.local scripts/v13-run.ts > v13-run-$(date +%s).log 2>&1
 *
 * Pre-flight: probes GLM (z.ai) + Moonshot balances and refuses to start
 * below the threshold — never again a run launched on a dying account.
 * Post-run: reports per-provider cost (central meter), trust, and the
 * kimi-independence audit (zero kimi calls outside final judge).
 */
if (!process.env.NODE_OPTIONS?.includes('max-old-space-size') && !process.argv.includes('--heap-capped')) {
  const { spawn } = await import('child_process');
  const child = spawn(process.execPath, [
    '--max-old-space-size=3072',
    // bare node cannot resolve the lib's extensionless TS imports — the
    // respawn must carry the tsx loader (--import tsx), not node alone.
    '--import', 'tsx',
    // --heap-capped is a SCRIPT arg (prevents respawn loops) — placing it
    // before the script path makes node reject it as an unknown node flag.
    ...process.argv.slice(1).filter(a => a !== '--heap-capped'),
    '--heap-capped',
  ], { stdio: 'inherit', env: process.env });
  child.on('exit', (code) => process.exit(code ?? 0));
  await new Promise(() => {});
}

import './v13-cassette-env';
// lib/ is CJS-compiled (.ts without type:module) — static named imports fail
// the interop lexer from an .mts entrypoint. Dynamic imports, same pattern
// as eval-integrity-v1.mts.
const { runAndPublishInquiry } = await import('../lib/agent/inquiry-orchestrator');
const { beginCostScope, endCostScope, getCostScope, getCostScopeEntries } = await import('../lib/llm/unified-llm');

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

async function probeBalances(): Promise<{ glm: number | null; moonshot: number | null }> {
  const out: { glm: number | null; moonshot: number | null } = { glm: null, moonshot: null };
  try {
    // z.ai account report — console-internal but stable endpoint (verified
    // live 2026-12-19): Bearer key, availableBalance in USD on the intl host.
    const r = await fetch('https://api.z.ai/api/biz/account/query-customer-account-report', {
      headers: { Authorization: 'Bearer ' + (process.env.GLM_API_KEY ?? ''), Accept: 'application/json' },
    });
    const j = await r.json() as { data?: { availableBalance?: number | null; balance?: number | null } };
    out.glm = j.data?.availableBalance ?? j.data?.balance ?? null;
  } catch { out.glm = null; }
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

  // embedding pin enforcement (directive 2026-12-20): the provider that passed
  // the corpus compat gate at startup is pinned for the whole run. If it falls
  // mid-run the semantic engine throws capability_insufficient — NO failover,
  // NO degraded recall: clean stop with a written report.
  const capStop = (err: unknown) => {
    const msg = String((err as Error)?.message || err);
    if (!/capability_insufficient/.test(msg)) return false;
    const { writeFileSync } = require('fs');
    writeFileSync('logs/v13-capability-abort.json', JSON.stringify({
      at: new Date().toISOString(),
      reason: 'capability_insufficient',
      detail: msg.slice(0, 300),
      pin: process.env.EMBEDDING_PROVIDER_PIN ?? null,
    }, null, 1));
    console.error(`[v13] CAPABILITY_INSUFFICIENT — pinned embedding provider fell mid-run, clean stop. Report → logs/v13-capability-abort.json`);
    process.exit(1);
  };
  process.on('uncaughtException', (e) => { if (!capStop(e)) throw e; });
  process.on('unhandledRejection', (e) => { if (!capStop(e)) throw e; });

  // sustained-failure detector: pin-throws can be swallowed by pipeline-internal
  // error handling — this probe is the backstop. Two consecutive failures of the
  // PINNED provider (5min apart) = capability_insufficient, clean stop.
  if (process.env.EMBEDDING_PROVIDER_PIN) {
    let strikes = 0;
    setInterval(async () => {
      try {
        const { embedBatchDetailed } = await import('../lib/agent/semantic-engine');
        const r = await embedBatchDetailed(['capability probe'], 'search_query');
        if (!r.embeddings[0] || r.embeddings[0].every((x: number) => x === 0) || r.model === 'none') {
          strikes++;
        } else strikes = 0;
      } catch { strikes++; }
      if (strikes >= 2) capStop(new Error(`capability_insufficient: pinned provider '${process.env.EMBEDDING_PROVIDER_PIN}' failed 2 consecutive in-run probes`));
    }, 5 * 60 * 1000).unref();
  }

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
      // Routing-table truth: analyst-class tasks pin glm/GLM_WRITER (glm-5.3,
      // v13 regime) and PRODUCER_PINNED_TASKS strips any failover — verified statically.
      const src = readFileSync('lib/llm/unified-llm.ts', 'utf8');
      const pinned = /analyst_brief:\s*\{\s*provider:\s*"glm",\s*model:\s*GLM_WRITER/.test(src)
        && /strategic_analyst:\s*\{\s*provider:\s*"glm",\s*model:\s*GLM_WRITER/.test(src)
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
  // ── jury independence (static): the three seats must be nemotron/qwen/
  // minimax on freepool endpoints — GLM is the producer now, a glm jury seat
  // is self-judgment (directive 2026-12-19) ──
  const juryGreen = (() => {
    try {
      const jsrc = readFileSync('lib/agent/binary-criteria-judge.ts', 'utf8');
      const seatsBlock = jsrc.match(/DEFAULT_JURY_SEATS[\s\S]*?\];/);
      if (!seatsBlock) return false;
      const s = seatsBlock[0];
      return !/provider:\s*'glm'/.test(s)
        && s.includes('nemotron-3-ultra') && s.includes('qwen4-35b') && s.includes('minimax-m3.1');
    } catch { return false; }
  })();

  // ── zero-cost gate first: RAM, statics, verifier probe. The 3-call JSON
  // validation SPENDS (cents) — it must run only when everything free is
  // already green, otherwise an abort would still have cost money and the
  // no-relaunch-after-spend rule would freeze the run forever. ──
  const preRam = ram != null && ram >= 2;
  const zeroCostGreen = preRam
    && bal.glm != null && bal.glm >= BALANCE_FLOOR_USD && bal.moonshot != null && bal.moonshot >= 1
    && analystPinGreen && kimiReserved && juryGreen && probeGreen
    && (process.env.NOMOSX_LLM_MODE === 'record');
  if (!zeroCostGreen) {
    console.error('[v13] ABORT before the paid probe — a zero-cost line is red:');
    console.error(`[v13]   ram=${ram}GB glm=$${bal.glm} moonshot=$${bal.moonshot} pin=${analystPinGreen} kimi=${kimiReserved} jury=${juryGreen} verifiers=${probeGreen} cassette=${process.env.NOMOSX_LLM_MODE}`);
    console.error('[v13] no spend occurred — fix the red line and relaunch');
    process.exit(1);
  }

  // ── 3-call JSON validation on glm-5.3 (brief §2): jsonMode output must be
  // valid JSON with the reasoning burn controlled — measured, not assumed ──
  let jsonProbeGreen = false;
  let jsonProbeDetail = 'not run';
  try {
    const { callLLM } = await import('../lib/llm/unified-llm');
    let ok = 0;
    const notes: string[] = [];
    for (let i = 0; i < 3; i++) {
      try {
        const r = await callLLM({
          task: 'analyst_brief',
          jsonMode: true,
          maxTokens: 1500,
          temperature: 0.1,
          messages: [
            { role: 'system', content: 'Reply ONLY valid JSON: {"mechanisms":["..."],"confidence":0.0}' },
            { role: 'user', content: `Probe ${i + 1}: name one mechanism linking naval asymmetry to regional power projection. JSON only.` },
          ],
        });
        const parsed = JSON.parse(r.content);
        if (parsed && typeof parsed === 'object') { ok++; notes.push(`#${i + 1} ok (${r.tokensOutput}tok)`); }
        else notes.push(`#${i + 1} non-object`);
      } catch (e) { notes.push(`#${i + 1} FAIL ${(e as Error).message.slice(0, 60)}`); }
    }
    jsonProbeGreen = ok === 3;
    jsonProbeDetail = notes.join(' | ');
  } catch (e) { jsonProbeDetail = 'probe error: ' + (e as Error).message.slice(0, 80); }

  // ── cassette active: record mode + io-cassette wired (v13-cassette-env) ──
  const cassetteGreen = process.env.NOMOSX_LLM_MODE === 'record';
  const cassetteDetail = `mode=${process.env.NOMOSX_LLM_MODE ?? 'off'} (llm+io+NLI, même canal) cassette=${process.env.NOMOSX_LLM_CASSETTE ?? 'default'}`;

  const ramOk = ram != null && ram >= 2;
  const capOk = Number(process.env.NOMOSX_RUN_HARD_CAP_USD ?? 5) <= 5;

  const checklist: Array<[string, boolean | null, string]> = [
    ['solde GLM ≥ 3$ et Moonshot ≥ 1$', bal.glm != null && bal.glm >= BALANCE_FLOOR_USD && bal.moonshot != null && bal.moonshot >= 1, `glm=$${bal.glm} moonshot=$${bal.moonshot}`],
    ['plafond dur ≤5$/run actif', capOk, `cap=$${Math.min(Number(process.env.NOMOSX_RUN_HARD_CAP_USD ?? 5), Number(process.env.NOMOSX_STRATEGIC_BUDGET_USD ?? 4))}/run (pipeline-init, fail-closed)`],
    ['NOMOSX_HOLD_PUBLICATION=1', true, 'vérifié à l\'entrée'],
    ['analyste épinglé glm-5.3 sans repli', analystPinGreen, 'table de routage + PRODUCER_PIN'],
    ['jury sans GLM (nemotron/qwen4/minimax)', juryGreen, 'DEFAULT_JURY_SEATS statique'],
    ['3 appels JSON glm-5.3 valides', jsonProbeGreen, jsonProbeDetail],
    ['cassette complète activée', cassetteGreen, cassetteDetail],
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
        glmJuryAudit: (() => {
          // jury seats are freepool-pinned — the meter must show ZERO glm
          // calls tagged as jury/judge tasks (self-judgment contamination)
          const glmJury = entries.filter(e => e.provider === 'glm' && /jury|judge|council/i.test(e.task ?? ''));
          return { glmJuryCalls: glmJury.length, verdict: glmJury.length === 0 ? 'CLEAN — no glm at jury' : 'VIOLATION: ' + glmJury.map(e => e.task).join(',') };
        })(),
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
  console.log(`\n[v13] all subjects done — post-run balances: glm=$${post.glm} moonshot=$${post.moonshot} (compare with pre-flight for provider-side truth)`);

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
