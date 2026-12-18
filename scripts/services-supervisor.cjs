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
    });
    child.unref();
    child.on('error', (err) => log(`${svc.name}: spawn failed — ${err.message}`));
    log(`${svc.name}: spawned pid ${child.pid}`);
  } catch (err) {
    log(`${svc.name}: restart failed — ${err.message}`);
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
}

log('services supervisor started — watching embed:8090 quant:8100 (scan 60s)');
scan();
setInterval(scan, SCAN_MS);
