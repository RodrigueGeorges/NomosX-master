/**
 * SERVICES SUPERVISOR — keeps the local verification services alive.
 *
 * The verifier startup probes (capability-matrix) hard-stop any run when the
 * embed service (8090: reranker + NLI) or quant service (8100: MiniCheck) is
 * down — fail-closed by design. These services are plain uvicorn processes:
 * they die on reboot, crash on OOM, and nobody restarts them. v12 ran the
 * whole pipeline with the reranker silently degraded for exactly this reason.
 *
 * This supervisor checks both ports every 60s and relaunches any dead
 * service. Services take minutes to load their models — a started-but-cold
 * service still answers the probe once warm, so we only restart on a dead
 * port, never on a slow one. One restart cooldown (5min) per service —
 * a crash-looping service is a semantic problem, not an execution one.
 *
 * Run: node scripts/services-supervisor.cjs   (or SERVICES_SUPERVISOR_DISABLE=1)
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const LOG = path.join(ROOT, 'logs', 'services-supervisor.log');
const SCAN_MS = 60 * 1000;
const RESTART_COOLDOWN_MS = 5 * 60 * 1000;
const { execSync } = require('child_process');

/** Process-watched entries — the durable worker is a node/tsx process, not
 *  a port. Detected by command-line match; restarted through npm run. */
const PROCESS_WATCHES = [
  {
    name: 'durable-worker',
    match: 'pipeline-worker',
    cwd: ROOT,
    shell: 'cmd',
    args: ['/c', 'npm', 'run', 'worker:pipeline'],
    log: path.join(ROOT, 'logs', 'durable-worker.log'),
  },
];

function processAlive(match) {
  try {
    const out = execSync(
      `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '${match}' -and $_.Name -match 'node|tsx' } | Measure-Object | Select-Object -ExpandProperty Count"`,
      { windowsHide: true, encoding: 'utf8', timeout: 15000 }
    );
    return parseInt(out.trim(), 10) > 0;
  } catch {
    return true; // unsure → do not spawn a duplicate
  }
}

const SERVICES = [
  {
    name: 'embed', port: 8090, healthPath: '/health',
    cwd: path.join(ROOT, 'services', 'embed'),
    args: ['-m', 'uvicorn', 'server:app', '--host', '127.0.0.1', '--port', '8090'],
    log: path.join(ROOT, 'services', 'embed', 'embed-local.log'),
  },
  {
    name: 'quant', port: 8100, healthPath: '/health',
    cwd: path.join(ROOT, 'quant-service'),
    args: ['-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', '8100'],
    log: path.join(ROOT, 'quant-service', 'quant-local.log'),
  },
];

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try { fs.appendFileSync(LOG, line); } catch {}
  console.log(line.trim());
}

function portAlive(port, healthPath) {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: healthPath, method: 'GET', timeout: 4000 },
      (res) => { res.resume(); resolve(res.statusCode < 500); }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end();
  });
}

const lastRestart = {};

function startService(svc) {
  const now = Date.now();
  if (now - (lastRestart[svc.name] ?? 0) < RESTART_COOLDOWN_MS) {
    return; // crash-loop guard — a repeat death is semantic
  }
  lastRestart[svc.name] = now;
  log(`${svc.name}: port ${svc.port} dead — restarting (uvicorn ${svc.args.slice(3).join(' ')})`);
  try {
    const out = fs.openSync(svc.log, 'a');
    const child = spawn('python', svc.args, {
      cwd: svc.cwd, detached: true, stdio: ['ignore', out, out],
      windowsHide: true,
      // memory regime (user directive 2026-12-18): the embed service must NOT
      // load its ~1.5GB embedding model — embeddings come from NIM nemotron
      // (same vector space as the corpus). Reranker unaffected.
      env: (svc.name === 'embed' && fs.existsSync(path.join(ROOT, 'logs', 'enable-local-embed.flag')))
        // v13 green-watcher escape hatch (2026-12-20): when NIM is degraded and
        // RAM allows it, the watcher writes the flag — the embed service then
        // loads its local nemotron model (same vector space, ~1.5GB RAM).
        ? { ...process.env, EMBED_DISABLE_MODEL: '0' }
        : { ...process.env, EMBED_DISABLE_MODEL: '1' },
    });
    child.unref();
    child.on('error', (err) => log(`${svc.name}: spawn failed — ${err.message}`));
    log(`${svc.name}: spawned pid ${child.pid}`);
  } catch (err) {
    log(`${svc.name}: restart failed — ${err.message}`);
  }
}

function startProcessWatch(w) {
  const now = Date.now();
  if (now - (lastRestart[w.name] ?? 0) < RESTART_COOLDOWN_MS) return;
  lastRestart[w.name] = now;
  log(`${w.name}: process dead — restarting`);
  try {
    const out = fs.openSync(w.log, 'a');
    const child = spawn(w.shell, w.args, {
      cwd: w.cwd, detached: true, stdio: ['ignore', out, out],
      windowsHide: true, shell: false,
    });
    child.unref();
    child.on('error', (err) => log(`${w.name}: spawn failed — ${err.message}`));
    log(`${w.name}: spawned pid ${child.pid}`);
  } catch (err) {
    log(`${w.name}: restart failed — ${err.message}`);
  }
}

async function scan() {
  if (process.env.SERVICES_SUPERVISOR_DISABLE === '1') return;
  for (const svc of SERVICES) {
    try {
      const alive = await portAlive(svc.port, svc.healthPath);
      if (!alive) startService(svc);
    } catch (err) {
      log(`${svc.name}: scan error — ${err.message}`);
    }
  }
  for (const w of PROCESS_WATCHES) {
    try {
      if (!processAlive(w.match)) startProcessWatch(w);
    } catch (err) {
      log(`${w.name}: scan error — ${err.message}`);
    }
  }
}

// ─── v13 autolaunch (user directive 2026-12-18) ──────────────────────────
// v13 launches ITSELF on this machine, but only when ALL gates hold:
//   1. the integrity-v1 evaluation is complete (report exists)
//   2. the machine was rebooted AFTER the eval finished (clean memory slate)
//   3. no heavy work is running (eval/labeler/v13 itself) and free RAM ≥ 2GB
//   4. v13 has not already completed
// A quick death (<3min) means the balance pre-flight aborted — Rodrigue has
// not recharged yet; retry every 30min. A long run is the real thing.
const V13_STATE = path.join(ROOT, 'logs', 'v13-autolaunch-state.json');
const EVAL_REPORT = path.join(ROOT, 'data', 'calibration', 'integrity-v1-report.json');

function v13State() {
  try { return JSON.parse(fs.readFileSync(V13_STATE, 'utf8')); } catch { return { attempts: 0 }; }
}
function saveV13State(st) { try { fs.writeFileSync(V13_STATE, JSON.stringify(st)); } catch {} }

function bootTimeMs() {
  try {
    const out = execSync("powershell -NoProfile -Command \"(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToString('o')\"", { windowsHide: true, encoding: 'utf8', timeout: 15000 });
    return new Date(out.trim()).getTime();
  } catch { return 0; }
}

function freeRamGB() {
  try {
    const out = execSync('powershell -NoProfile -Command "(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory"', { windowsHide: true, encoding: 'utf8', timeout: 15000 });
    return parseInt(out.trim(), 10) / 1024 / 1024;
  } catch { return 0; }
}

function heavyWorkAlive() {
  for (const pat of ['eval-integrity-v1', 'label-integrity', 'v13-run']) {
    if (processAlive2(pat)) return pat;
  }
  return null;
}
// positive matcher: true when a process matching the pattern exists
function processAlive2(match) {
  try {
    // Self-match fix (2026-12-19): the querying powershell/cmd processes carry
    // the pattern in their OWN command lines, so an unfiltered query always
    // matches itself — proven live: the v13 autolaunch gate was permanently
    // closed. Heavy work is always node (tsx) or python — restrict the match
    // to those image names.
    const out = execSync(
      `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(node|python)' -and $_.CommandLine -match '${match}' } | Measure-Object | Select-Object -ExpandProperty Count"`,
      { windowsHide: true, encoding: 'utf8', timeout: 15000 }
    );
    return parseInt(out.trim(), 10) > 0;
  } catch { return true; } // unsure → assume busy, never launch into contention
}

let v13Launching = false;
const V13_MEMORY_ABORT = path.join(ROOT, 'logs', 'v13-memory-abort.json');

const V13_MANUAL_MARKER = path.join(ROOT, 'logs', 'v13-manual-launch');

function maybeLaunchV13() {
  if (process.env.V13_AUTOLAUNCH_DISABLE === '1') return;
  // manual-launch regime (directive 2026-12-19): ONE launch, operator-driven,
  // never auto-relaunched after a spend. The marker file is terminal.
  if (fs.existsSync(V13_MANUAL_MARKER)) return;
  if (v13Launching) return;
  // memory abort is TERMINAL for autolaunch (user directive 2026-12-18):
  // no retry loop — the operator decides whether MiniCheck moves off-machine
  if (fs.existsSync(V13_MEMORY_ABORT)) return;
  const st = v13State();
  if (st.completed) return;
  if (st.nextRetryAfter && Date.now() < st.nextRetryAfter) return;
  if (!fs.existsSync(EVAL_REPORT)) return; // eval not done
  const reportMtime = fs.statSync(EVAL_REPORT).mtimeMs;
  const boot = bootTimeMs();
  if (boot < reportMtime) return; // machine not rebooted since the eval finished
  const heavy = heavyWorkAlive();
  if (heavy) return; // never in parallel with heavy work
  if (freeRamGB() < 2) return; // memory regime: refuse a contended start

  v13Launching = true;
  const ts = Math.floor(Date.now() / 1000);
  const logPath = path.join(ROOT, `v13-run-${ts}.log`);
  log(`v13 autolaunch: gates green (eval done, rebooted ${new Date(boot).toISOString()}, RAM free ${freeRamGB().toFixed(1)}GB) — launching, log ${logPath}`);
  const started = Date.now();
  try {
    const out = fs.openSync(logPath, 'a');
    // direct node + tsx loader — the cmd/npx chain dies silently in the
    // task-scheduler environment (proven: empty logs, exit 1 in 30s). The
    // direct spawn is canary-proven: full checklist output.
    const nodeExe = process.execPath;
    const child = spawn(nodeExe, ['--import', 'tsx', '--env-file=.env.local', 'scripts/v13-run.mts'], {
      cwd: ROOT, detached: true, stdio: ['ignore', out, out], windowsHide: true, shell: false,
      env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=3072' },
    });
    child.unref();
    st.attempts = (st.attempts ?? 0) + 1;
    st.lastLaunch = new Date().toISOString();
    saveV13State(st);
    child.on('exit', (code) => {
      const mins = (Date.now() - started) / 60000;
      const st2 = v13State();
      if (mins < 3) {
        // fast death — almost certainly the balance pre-flight abort; retry
        // every 30min until Rodrigue's recharge lands
        st2.nextRetryAfter = Date.now() + 30 * 60 * 1000;
        log(`v13 died fast (${mins.toFixed(1)}min, exit ${code}) — balance pre-flight abort assumed; retry in 30min`);
      } else {
        st2.completed = true;
        st2.completedAt = new Date().toISOString();
        log(`v13 finished after ${mins.toFixed(0)}min (exit ${code}) — autolaunch complete, no further attempts`);
      }
      saveV13State(st2);
      v13Launching = false;
    });
    child.on('error', (err) => { log(`v13 spawn error: ${err.message}`); v13Launching = false; });
  } catch (err) {
    log(`v13 launch failed: ${err.message}`);
    v13Launching = false;
  }
}

log('services supervisor started — watching embed:8090 quant:8100 durable-worker + v13-autolaunch gates (scan 60s)');
scan();
setInterval(scan, SCAN_MS);
setInterval(maybeLaunchV13, SCAN_MS);
setTimeout(maybeLaunchV13, 15000);
