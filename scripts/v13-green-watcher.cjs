/**
 * v13 green-watcher — ONE launch, ever. Two embedding recovery paths:
 *
 *  A) NIM path — the hosted nemotron endpoint recovers: fire if RAM >= 2GB.
 *  B) Local path — NIM stays dead but RAM >= 3.3GB free: enable the embed
 *     service's local nemotron model (same vector space, ~1.5GB RAM) via the
 *     flag file the supervisor honors, wait for it to load, fire if the
 *     service then serves embeddings and RAM is still >= 2GB.
 *
 * Fires once and writes logs/v13-watcher-fired.json — terminal. Never
 * relaunches after any spend (brief 2026-12-19).
 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FIRED = path.join(ROOT, 'logs', 'v13-watcher-fired.json');
const WATCHER_LOG = path.join(ROOT, 'logs', 'v13-watcher.log');
const MEMORY_ABORT = path.join(ROOT, 'logs', 'v13-memory-abort.json');
const ENABLE_FLAG = path.join(ROOT, 'logs', 'enable-local-embed.flag');
const LOCAL_BASE = 'http://127.0.0.1:8090';

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFileSync(WATCHER_LOG, line);
  console.log(line.trim());
}

function freeRamGB() {
  try {
    const out = execSync('powershell -NoProfile -Command "(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory"', { windowsHide: true }).toString();
    return parseInt(out.trim(), 10) / 1048576;
  } catch { return 0; }
}

function v13Alive() {
  try {
    const out = execSync('powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name=\'node.exe\'\\" | Where-Object { $_.CommandLine -match \'v13-run\' } | Measure-Object | Select-Object -ExpandProperty Count"', { windowsHide: true }).toString();
    return parseInt(out.trim(), 10) > 0;
  } catch { return false; }
}

async function probeLocalEmbed() {
  try {
    const r = await fetch(`${LOCAL_BASE}/embed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ texts: ['probe'], input_type: 'search_query' }),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) return false;
    const j = await r.json();
    return Array.isArray(j.embeddings) && j.embeddings.length === 1 && Array.isArray(j.embeddings[0]);
  } catch { return false; }
}

async function probeNimEmbed() {
  try {
    const key = fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8').match(/^NVIDIA_API_KEY=(.+)$/m)?.[1]?.trim();
    if (!key) return false;
    const r = await fetch('https://integrate.api.nvidia.com/v1/embeddings', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'nvidia/nemotron-3.5-embed-1b', input: ['probe'], input_type: 'query' }),
      signal: AbortSignal.timeout(20000),
    });
    return r.ok;
  } catch { return false; }
}

async function probeDeepinfraEmbed() {
  try {
    const env = fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8');
    const key = env.match(/^DEEPINFRA_API_KEY=(.+)$/m)?.[1]?.trim() || env.match(/^DEEPINFRA_TOKEN=(.+)$/m)?.[1]?.trim();
    if (!key) return false;
    const r = await fetch('https://api.deepinfra.com/v1/openai/embeddings', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'nvidia/Nemotron-3.5-Embed-1B-BF16', input: ['probe'], input_type: 'query' }),
      signal: AbortSignal.timeout(20000),
    });
    return r.ok;
  } catch { return false; }
}

function killEmbedService() {
  try {
    execSync('powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name=\'python.exe\'\\" | Where-Object { $_.CommandLine -match \'8090\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"', { windowsHide: true });
    return true;
  } catch { return false; }
}

function fire(ram, via, backend) {
  const ts = Math.floor(Date.now() / 1000);
  const logPath = path.join(ROOT, `v13-run-${ts}.log`);
  log(`GREEN via ${via}: RAM ${ram.toFixed(2)}GB — FIRING the single v13 launch, log ${logPath}`);
  const out = fs.openSync(logPath, 'a');
  const child = spawn(process.execPath, ['--import', 'tsx', '--env-file=.env.local', 'scripts/v13-run.mts'], {
    cwd: ROOT, detached: true, stdio: ['ignore', out, out], windowsHide: true, shell: false,
    env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=3072', EMBEDDING_PROVIDER_PIN: backend || '' },
  });
  child.unref();
  fs.writeFileSync(FIRED, JSON.stringify({ firedAt: new Date().toISOString(), pid: child.pid, logPath, ram, via }, null, 1));
  log(`fired — pid ${child.pid}. Watcher disarmed permanently.`);
  process.exit(0);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const { execFileSync } = require('child_process');
const VALIDATED_FLAG = path.join(ROOT, 'logs', 'embedding-v2-validated.json');

/** Corpus compat gate (directive 2026-12-20): 10 random v2 rows re-embedded
 *  through the candidate provider, all cosine >= 0.99 required. Runs the
 *  tsx script as a child process; exit 0 = compatible. */
function corpusCompatGreen(backend) {
  try {
    execFileSync(process.execPath, ['--import', 'tsx', '--env-file=.env.local', 'scripts/embed-corpus-compat.mts', backend], {
      cwd: ROOT, stdio: ['ignore', fs.openSync(WATCHER_LOG, 'a'), fs.openSync(WATCHER_LOG, 'a')], windowsHide: true, timeout: 300000,
    });
    return true;
  } catch { return false; }
}

async function tick() {
  if (fs.existsSync(FIRED)) { log('already fired — exiting'); process.exit(0); }
  if (fs.existsSync(MEMORY_ABORT)) { log('memory abort marker present — terminal, exiting'); process.exit(0); }
  if (v13Alive()) { log('v13 already running — nothing to do, exiting'); process.exit(0); }

  const ram = freeRamGB();

  // v2 corpus gate (directive 2026-12-20): no launch until the re-embedded
  // corpus is validated — firing on the corrupt legacy corpus is worse than
  // not firing at all
  if (!fs.existsSync(VALIDATED_FLAG)) {
    log(`waiting — embedding_v2 not validated yet (re-embedding in progress), RAM ${ram.toFixed(2)}GB`);
    return;
  }
  if (ram < 2) { log(`waiting — RAM ${ram.toFixed(2)}GB < 2`); return; }

  // probe, compat-gate, fire — per provider. The pin follows the provider
  // that PASSED the corpus compat test; mid-run failover is forbidden.
  if (await probeNimEmbed()) {
    log('NIM alive — running corpus compat gate (10 docs, pinned nvidia)');
    if (corpusCompatGreen('nvidia')) fire(ram, 'nim-embeddings', 'nvidia');
    log('NIM corpus compat FAILED — not firing on nvidia');
  }
  if (await probeDeepinfraEmbed()) {
    log('deepinfra alive — running corpus compat gate (10 docs, pinned deepinfra)');
    if (corpusCompatGreen('deepinfra')) fire(ram, 'deepinfra-embeddings', 'deepinfra');
    log('deepinfra corpus compat FAILED — not firing');
  }
  if (await probeLocalEmbed()) {
    log('local service alive — running corpus compat gate (pinned nemotronlocal)');
    if (corpusCompatGreen('nemotronlocal')) fire(ram, 'local-embed-service', 'nemotronlocal');
    log('local corpus compat FAILED — not firing');
  }

  log(`waiting — RAM ${ram.toFixed(2)}GB, no provider fully green (probe+compat)`);
}

log('v13 green-watcher started — NIM probe + local-model fallback, single-fire');
tick();
setInterval(tick, 60 * 1000);
