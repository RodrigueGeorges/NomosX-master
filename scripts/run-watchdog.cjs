/**
 * RUN WATCHDOG — detects dead pipeline runs and re-dispatches them.
 * Execution-model gap closure: checkpoints existed, the supervisor did not.
 * Scans every 5min for PipelineRun rows stuck 'running' with stale updatedAt
 * (>10min = owner process dead), verifies no live funnel, re-dispatches via
 * the funnel direct path so durable checkpoints serve completed steps.
 * Max 2 resumes/run, 1h cooldown — repeat death is semantic, not execution.
 * WATCHDOG_DISABLE=1 to turn off.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.local') });
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const LOG = path.join(__dirname, '..', 'logs', 'watchdog.log');
const STATE = path.join(__dirname, '..', 'logs', 'watchdog-state.json');
const STALE_MS = 10 * 60 * 1000;
const SCAN_MS = 5 * 60 * 1000;
const RESUME_COOLDOWN_MS = 60 * 60 * 1000;
const MAX_RESUMES = 2;
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}
`;
  try { fs.appendFileSync(LOG, line); } catch {}
  console.log(line.trim());
}
function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { resumes: {} }; }
}
function saveState(s) { try { fs.writeFileSync(STATE, JSON.stringify(s)); } catch {} }
function funnelAlive() {
  try {
    const out = execSync('powershell -Command "Get-Process node -ErrorAction SilentlyContinue | Measure-Object | Select-Object -ExpandProperty Count"', { encoding: 'utf8', timeout: 15000 });
    const n = parseInt(out.trim(), 10);
    return n > 3; // monitor(1) + server(1) + margin — a funnel adds more; coarse but safe against double-dispatch
  } catch { return true; } // unsure → do not dispatch
}
async function scan() {
  if (process.env.WATCHDOG_DISABLE === '1') return;
  let prisma;
  try {
    const { PrismaClient } = require('@prisma/client');
    prisma = new PrismaClient();
  } catch (e) { log(`prisma unavailable: ${e.message}`); return; }
  try {
    const stale = await prisma.pipelineRun.findMany({
      where: {
        status: 'running',
        updatedAt: { lt: new Date(Date.now() - STALE_MS) },
        startedAt: { gte: new Date(Date.now() - 12 * 3600 * 1000) },
      },
      select: { id: true, question: true, updatedAt: true },
      take: 5,
    });
    if (stale.length === 0) return;
    if (funnelAlive()) return;
    const state = loadState();
    for (const run of stale) {
      const rec = state.resumes[run.id] || { count: 0, last: 0 };
      if (rec.count >= MAX_RESUMES) { log(`run ${run.id} exhausted resumes — left dead`); continue; }
      if (Date.now() - rec.last < RESUME_COOLDOWN_MS) continue;
      log(`DEAD RUN: ${run.id} — "${String(run.question || '').slice(0, 70)}" — resume ${rec.count + 1}/${MAX_RESUMES}`);
      state.resumes[run.id] = { count: rec.count + 1, last: Date.now() };
      saveState(state);
      const child = spawn('npx', ['tsx', 'scripts/test-funnel.ts', String(run.question || ''), 'direct'], {
        cwd: path.join(__dirname, '..'), detached: true, stdio: 'ignore', shell: true, env: process.env,
      });
      child.unref();
      log(`resume dispatched for ${run.id} (pid ${child.pid})`);
    }
  } catch (e) { log(`scan error: ${e.message}`); }
  finally { try { await prisma.$disconnect(); } catch {} }
}
log('watchdog started — scanning every 5min');
scan();
setInterval(scan, SCAN_MS);
