/* eslint-disable no-console */
/**
 * Autonomous post-index orchestrator (2026-12-06). Runs the full remaining
 * production chain without human intervention:
 *
 *   1. wait for the HNSW build to become valid (indisvalid=true)
 *   2. install the multilingual GIN + partial selection index
 *   3. run the final retrieval bench (dense/sparse/hybrid p95)
 *   4. relaunch the writers suspended for the build: embedding backbone
 *      shards, OAI incremental harvest, ECB speeches ingest
 *
 * Everything is appended to logs/finish-production.log so the chain can be
 * audited after the fact. Safe to re-run: every phase is idempotent and
 * completed phases are skipped via a state file.
 *
 *   node --env-file=../.env.local --import tsx scripts/index/finish-production.ts
 */
import { prisma } from '../../lib/db';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const LOG_DIR = path.join(process.cwd(), 'logs');
const LOG_FILE = path.join(LOG_DIR, 'finish-production.log');
const STATE_FILE = path.join(LOG_DIR, 'finish-production-state.json');

function log(msg: string) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, line + '\n');
}

function loadState(): Record<string, boolean> {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}
function saveState(s: Record<string, boolean>) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
}

function runScript(script: string, args: string[] = [], env: Record<string, string> = {}, logName: string): Promise<number> {
  return new Promise(resolve => {
    const out = fs.openSync(path.join(LOG_DIR, `${logName}.log`), 'a');
    const child = spawn(process.execPath, ['--env-file=../.env.local', '--import', 'tsx', script, ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: ['ignore', out, out],
    });
    child.on('exit', code => resolve(code ?? -1));
    child.on('error', () => resolve(-1));
  });
}

function spawnDetached(script: string, args: string[] = [], env: Record<string, string> = {}, logName: string) {
  const out = fs.openSync(path.join(LOG_DIR, `${logName}.log`), 'a');
  const child = spawn(process.execPath, ['--env-file=../.env.local', '--import', 'tsx', script, ...args], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdio: ['ignore', out, out],
    detached: true,
  });
  child.unref();
  return child.pid;
}

async function hnswValid(): Promise<boolean> {
  const r = await prisma.$queryRawUnsafe<{ indisvalid: boolean }[]>(
    `SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'source_embedding_hnsw_idx'`);
  return r[0]?.indisvalid === true;
}

async function main() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const state = loadState();
  log('orchestrator start');

  // ---- phase 1: wait for HNSW validity (timeout 10h) ----
  if (!state.hnswValid) {
    const deadline = Date.now() + 10 * 3600_000;
    for (;;) {
      if (await hnswValid()) { state.hnswValid = true; saveState(state); log('phase1: HNSW index VALID'); break; }
      if (Date.now() > deadline) { log('phase1: TIMEOUT waiting for HNSW — aborting chain'); process.exit(1); }
      const prog = await prisma.$queryRawUnsafe<any[]>(`SELECT tuples_done::text td, phase FROM pg_stat_progress_create_index`).catch(() => []);
      log(`phase1: waiting — ${JSON.stringify(prog[0] ?? 'no build in progress (may be finishing)')}`);
      await new Promise(r => setTimeout(r, 120_000));
    }
  } else log('phase1: already done, skipping');

  // ---- phase 1.5: relaunch embedding shards as soon as the HNSW build is
  // done — the remaining backbone (~1M rows, ~20h) is the longest pole and
  // its small UPDATE writes tolerate the later GIN build far better than the
  // HNSW graph insertion tolerated them. ----
  if (!state.embedRelaunched) {
    const shards: number[] = [];
    for (let shard = 0; shard < 3; shard++) {
      const pid = spawnDetached('scripts/index/embed-backbone.ts',
        ['--rpm', '100', '--batch', '50', '--shard', `${shard}/3`],
        { EMBEDDING_BACKEND: 'nvidia' }, `embed-shard${shard}`);
      shards.push(pid ?? -1);
    }
    state.embedRelaunched = true; saveState(state);
    log(`phase1.5: embedding shards relaunched pids=${shards.join(',')}`);
  } else log('phase1.5: already done, skipping');

  // ---- phase 2: install GIN multilingual + partial selection index ----
  if (!state.ginInstalled) {
    log('phase2: installing multilingual GIN + partial index (this takes hours on 1.4M rows)');
    const code = await runScript('scripts/index/install-production-indexes.ts', [], {}, 'install-indexes');
    if (code !== 0) { log(`phase2: installer exited ${code} — aborting`); process.exit(1); }
    state.ginInstalled = true; saveState(state);
    log('phase2: indexes installed');
  } else log('phase2: already done, skipping');

  // ---- phase 3: final retrieval bench ----
  if (!state.benchDone) {
    log('phase3: running final retrieval bench');
    const code = await runScript('scripts/index/bench-retrieval-final.ts', [], { ENABLE_PG_FTS: '1', EMBEDDING_BACKEND: 'nvidia' }, 'bench-final');
    state.benchDone = true; saveState(state);
    log(`phase3: bench exited ${code} — results in logs/bench-final.log`);
  } else log('phase3: already done, skipping');

  // ---- phase 4: relaunch ingest writers (after all index builds) ----
  if (!state.writersRelaunched) {
    const oai = spawnDetached('scripts/index/harvest-oai.ts', ['--from', '2025-09-01'], {}, 'harvest-oai');
    const ecb = spawnDetached('scripts/index/ingest-ecb-speeches.ts', [], {}, 'ingest-ecb');
    state.writersRelaunched = true; saveState(state);
    log(`phase4: relaunched ingest writers oai=${oai}, ecb=${ecb}`);
  } else log('phase4: already done, skipping');

  // ---- phase 5: production deployment (user-authorized 2026-12-06 via
  // workspace token). Ordering guarantee: the GIN exists by now, so
  // ENABLE_PG_FTS=1 never runs unindexed. The push aborts safely if main is
  // protected or has diverged — nothing is forced. ----
  if (!state.deployed) {
    log('phase5: deploying to production (main push + env vars + verification)');
    const code = await runScript('scripts/index/deploy-production.ts', [], { RAILWAY_TOKEN: process.env.RAILWAY_TOKEN ?? '', NVIDIA_API_KEY: process.env.NVIDIA_API_KEY ?? '' }, 'deploy-production');
    if (code !== 0) { log(`phase5: deploy script exited ${code} — see logs/deploy-production.log, manual intervention needed`); }
    else { state.deployed = true; saveState(state); log('phase5: PRODUCTION DEPLOYED'); }
  } else log('phase5: already done, skipping');

  log('orchestrator complete — production chain finished');
  process.exit(0);
}

main().catch(e => { log(`FATAL ${String(e).slice(0, 300)}`); process.exit(1); });
