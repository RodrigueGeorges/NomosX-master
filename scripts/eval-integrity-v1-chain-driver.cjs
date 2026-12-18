/**
 * integrity-v1 chained driver — pilot now, final when labeling completes.
 * 1. Runs eval-integrity-v1 immediately on already-cross-labeled agreements
 *    (chain verdicts are resumable — this pre-computes the expensive part
 *    while MiniMax finishes the tail).
 * 2. Waits for the labeling process to exit, plus a settle delay.
 * 3. Runs the eval again — full report + audit export.
 * Writes logs/integrity-v1-driver-status.json at each step.
 */
const { spawn, execSync } = require('child_process');
const fs = require('fs');

const STATUS = 'logs/integrity-v1-driver-status.json';
function status(obj) {
  fs.writeFileSync(STATUS, JSON.stringify({ ...obj, at: new Date().toISOString() }, null, 1));
}

function labelingAlive() {
  try {
    const out = execSync(
      `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'label-integrity' -and $_.Name -match 'node' } | Measure-Object | Select-Object -ExpandProperty Count"`,
      { encoding: 'utf8', timeout: 15000 }
    );
    return parseInt(out.trim(), 10) > 0;
  } catch { return false; }
}

function minimaxCount() {
  try {
    return fs.readFileSync('data/calibration/integrity-v1-labels-minimax.jsonl', 'utf8').split('\n').filter(Boolean).length;
  } catch { return 0; }
}

function runEval(tag) {
  return new Promise((resolve) => {
    status({ phase: tag, state: 'running', minimax: minimaxCount() });
    const log = fs.openSync(`logs/eval-integrity-v1-${tag}.log`, 'a');
    const child = spawn('npx', ['tsx', '--env-file=.env.local', 'scripts/eval-integrity-v1.mts'], {
      stdio: ['ignore', log, log], shell: true, windowsHide: true,
    });
    child.on('exit', (code) => {
      status({ phase: tag, state: code === 0 ? 'done' : `exit-${code}`, minimax: minimaxCount() });
      resolve(code);
    });
    child.on('error', (err) => {
      status({ phase: tag, state: 'spawn-error', error: err.message });
      resolve(1);
    });
  });
}

function relaunchLabeler() {
  // user directive: 10 minutes without a new label = automatic relaunch.
  // The labeler resumes incrementally from the labels file — a relaunch
  // loses nothing.
  log2('labeler stale >10min or dead with work remaining — relaunching');
  try {
    const out = fs.openSync('label-integrity.log', 'a');
    const child = spawn('node', ['scripts/label-integrity-v1.cjs'], {
      detached: true, stdio: ['ignore', out, out], windowsHide: true,
    });
    child.unref();
  } catch (e) { log2('relaunch failed: ' + e.message); }
}
function log2(msg) {
  const line = `[${new Date().toISOString()}] ${msg}
`;
  try { fs.appendFileSync('logs/integrity-driver.log', line); } catch {}
  console.log(line.trim());
}

async function waitForLabeling() {
  status({ phase: 'wait-labeling', state: 'waiting', minimax: minimaxCount() });
  // the labeler may finish between scans — require it dead AND the count
  // stable across two scans (guards against a scanning race mid-append).
  // 10min without progress while incomplete = relaunch (permanent rule).
  let last = -1, stableScans = 0, lastProgressAt = Date.now(), lastRelaunchAt = 0;
  for (;;) {
    const alive = labelingAlive();
    const n = minimaxCount();
    if (n > last) { lastProgressAt = Date.now(); stableScans = 0; }
    if (!alive && n === last) {
      stableScans++;
      // completion: dead + stable — but only if coverage is effectively
      // finished; the labeler prints DONE and exits on completion, so death
      // with stability IS the completion signal either way
      if (stableScans >= 2) return n;
    } else {
      stableScans = 0;
    }
    // stale guard: no progress for 10min while the labeler should still be
    // working. One relaunch per 10min at most — a crash-loop is semantic.
    const staleMs = Date.now() - lastProgressAt;
    if (staleMs > 10 * 60 * 1000 && Date.now() - lastRelaunchAt > 10 * 60 * 1000 && stableScans < 2) {
      lastRelaunchAt = Date.now();
      lastProgressAt = Date.now();
      relaunchLabeler();
    }
    last = n;
    await new Promise(r => setTimeout(r, 60000));
  }
}

(async () => {
  await runEval('pilot');
  const finalCount = await waitForLabeling();
  status({ phase: 'final', state: 'labeling-complete', minimax: finalCount });
  await runEval('final');
  status({ phase: 'complete', state: 'done', minimax: finalCount });
})();
