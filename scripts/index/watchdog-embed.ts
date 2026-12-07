/* eslint-disable no-console */
/**
 * Embedding backbone watchdog (2026-12-07). Granular autonomous monitoring
 * of the classes of failure actually observed in production:
 *
 *   1. WRONG-SPACE WRITES — any row embedded with a model other than nemotron
 *      since the watchdog started (the 2026-12-07 near-miss). Alert only;
 *      rows self-heal via the driver's embeddingModel<>model reselection.
 *   2. WRONGFUL EXCLUSIONS — excluded:content-screening growing faster than
 *      genuine poison can explain (>20/hour means transient misclassification,
 *      the bug fixed in 44e6da1 — means the driver is running pre-fix code).
 *   3. SHARD DEATH — fewer than 3 embed-backbone processes alive: relaunch
 *      the missing count with EMBEDDING_BACKEND=nvidia strictly pinned.
 *   4. STALL — zero rows embedded in 30min while candidates remain.
 *
 * Everything appended to logs/watchdog.log. Run detached:
 *   node --env-file=../.env.local --import tsx scripts/index/watchdog-embed.ts
 */
import { prisma } from '../../lib/db';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';

const LOG = path.join(process.cwd(), 'logs', 'watchdog.log');
const MODEL = 'nemotron-3.5-embed-1b';
const TARGET_SHARDS = 3;
const CYCLE_MS = 10 * 60_000;

function log(msg: string) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  fs.appendFileSync(LOG, line + '\n');
}

const PIDFILE = path.join(process.cwd(), 'logs', 'embed-shards.pids');

function readPidFile(): number[] {
  try { return fs.readFileSync(PIDFILE, 'utf8').split(/\s+/).filter(Boolean).map(Number); } catch { return []; }
}
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function shardPids(): number[] {
  // pid-file based detection (2026-12-07 fix): the previous powershell/WMI
  // detection broke on nested-quote escaping, reported 0 shards while 11 ran,
  // and the watchdog itself spawned 3 duplicates every cycle. The watchdog
  // launches the shards, so it tracks their pids directly.
  return readPidFile().filter(alive);
}

function relaunchShard(shard: number) {
  const out = fs.openSync(path.join(process.cwd(), 'logs', `embed-shard${shard}.log`), 'a');
  const err = fs.openSync(path.join(process.cwd(), 'logs', `embed-shard${shard}-err.log`), 'a');
  const child = spawn(process.execPath,
    ['--env-file=../.env.local', '--import', 'tsx', 'scripts/index/embed-backbone.ts', '--rpm', '100', '--batch', '50', '--shard', `${shard}/${TARGET_SHARDS}`],
    { cwd: process.cwd(), env: { ...process.env, EMBEDDING_BACKEND: 'nvidia' }, stdio: ['ignore', out, err], detached: true });
  child.unref();
  const existing = readPidFile().filter(alive).filter(p => p !== child.pid);
  fs.writeFileSync(PIDFILE, [...existing, child.pid].join('\n'));
  return child.pid;
}

async function cycle(state: { lastEmbedded: number; lastProgress: number; exclusionsBaseline: number }) {
  const rows = await prisma.$queryRawUnsafe<any[]>(`
    SELECT count(*) FILTER (WHERE embedding IS NOT NULL AND "embeddingModel"='${MODEL}')::int embedded,
           count(*) FILTER (WHERE embedding IS NOT NULL AND "embeddingModel" IS NOT NULL AND "embeddingModel"<>'${MODEL}' AND "embeddingModel"<>'excluded:content-screening')::int foreign_vectors,
           count(*) FILTER (WHERE "embeddingModel"='excluded:content-screening')::int excluded,
           count(*) FILTER (WHERE "deletedAt" IS NULL AND embedding IS NULL AND coalesce(abstract,'')<>'')::int remaining
    FROM "Source"`);
  const { embedded, foreign_vectors, excluded, remaining } = rows[0];

  // check 1: wrong-space writes
  if (foreign_vectors > 0) log(`ALERT wrong-space: ${foreign_vectors} rows carry non-nemotron vectors — driver will re-select them, but check shard env pinning`);

  // check 2: exclusion rate
  const exclDelta = excluded - state.exclusionsBaseline;
  if (exclDelta > 20) log(`ALERT exclusions +${exclDelta} this cycle — exceeds genuine poison rate, possible transient misclassification regression`);
  state.exclusionsBaseline = excluded;

  // check 3: shard death
  const pids = shardPids();
  if (pids.length < TARGET_SHARDS && remaining > 1000) {
    // kill-then-relaunch exactly TARGET_SHARDS: the alive subset cannot be
    // mapped back to shard indices, and duplicates on one keyspace would
    // double the API spend on identical rows. Resume is costless by design.
    log(`HEAL shards ${pids.length}/${TARGET_SHARDS} alive — restarting the full set`);
    for (const pid of pids) { try { process.kill(pid); } catch { /* already dead */ } }
    fs.writeFileSync(PIDFILE, '');
    await new Promise(r => setTimeout(r, 3000));
    for (let s = 0; s < TARGET_SHARDS; s++) relaunchShard(s);
  }

  // check 4: stall
  if (embedded > state.lastEmbedded) { state.lastEmbedded = embedded; state.lastProgress = Date.now(); }
  else if (Date.now() - state.lastProgress > 30 * 60_000 && remaining > 1000) {
    log(`ALERT stall: no embedding progress in 30min with ${remaining} remaining — backend dead or quota wall; shards need manual review`);
    state.lastProgress = Date.now(); // avoid log spam: report once per 30min window
  }

  const rate = embedded / Math.max((Date.now() - startedAt) / 60000, 1);
  log(`status embedded=${embedded} remaining=${remaining} excluded=${excluded} shards=${pids.length}/${TARGET_SHARDS} sessionRate=${rate.toFixed(0)}/min`);
}

const startedAt = Date.now();
async function main() {
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  log('watchdog start');
  const state = { lastEmbedded: 0, lastProgress: Date.now(), exclusionsBaseline: 0 };
  const init = await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::int c FROM "Source" WHERE "embeddingModel"='excluded:content-screening'`);
  state.exclusionsBaseline = init[0]?.c ?? 0;
  for (;;) {
    await cycle(state).catch(e => log(`cycle error: ${String(e).slice(0, 150)}`));
    await new Promise(r => setTimeout(r, CYCLE_MS));
  }
}
main();
