/**
 * reembed finisher — unattended completion chain (directive 2026-12-20):
 * waits for logs/reembed-v2-report.json, then runs the validation script
 * (30-doc reproducibility + 10-title top-5 + HNSW rebuild). If validation
 * passes: flips EMBEDDING_STORE_COLUMN=embedding_v2 in .env.local and writes
 * logs/embedding-v2-validated.json — the watcher's last gate. If validation
 * fails: writes the flag as {validated:false} with the reason — v13 stays
 * frozen, no silent degradation.
 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const REPORT = path.join(ROOT, 'logs', 'reembed-v2-report.json');
const FLAG = path.join(ROOT, 'logs', 'embedding-v2-validated.json');
const LOG = path.join(ROOT, 'logs', 'reembed-finisher.log');

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFileSync(LOG, line);
  console.log(line.trim());
}

log('finisher armed — waiting for reembed-v2 completion');

const iv = setInterval(() => {
  if (!fs.existsSync(REPORT)) return;
  clearInterval(iv);
  if (fs.existsSync(FLAG)) { log('flag already exists — nothing to do'); process.exit(0); }

  log('reembed done — running validation (30-doc cosine + 10-title top-5 + HNSW)');
  try {
    execFileSync(process.execPath, ['--import', 'tsx', '--env-file=.env.local', 'scripts/validate-embedding-v2.mts'], {
      cwd: ROOT, stdio: ['ignore', fs.openSync(LOG, 'a'), fs.openSync(LOG, 'a')], windowsHide: true, timeout: 1800000,
    });
    // validation green — flip the store column
    const envPath = path.join(ROOT, '.env.local');
    let env = fs.readFileSync(envPath, 'utf8');
    if (/^EMBEDDING_STORE_COLUMN=/m.test(env)) {
      env = env.replace(/^EMBEDDING_STORE_COLUMN=.*$/m, 'EMBEDDING_STORE_COLUMN=embedding_v2');
    } else {
      env += `\n# Validated nemotron corpus space (2026-12-20) — retrieval+writes use embedding_v2\nEMBEDDING_STORE_COLUMN=embedding_v2\n`;
    }
    fs.writeFileSync(envPath, env);
    fs.writeFileSync(FLAG, JSON.stringify({ validated: true, at: new Date().toISOString() }, null, 1));
    log('VALIDATION GREEN — store flipped to embedding_v2, flag written. The watcher may now fire.');
  } catch (e) {
    fs.writeFileSync(FLAG, JSON.stringify({ validated: false, at: new Date().toISOString(), reason: String(e.message || e).slice(0, 200) }, null, 1));
    log('VALIDATION FAILED — flag written as invalidated; v13 stays frozen. Read the log above.');
  }
  process.exit(0);
}, 60000);
