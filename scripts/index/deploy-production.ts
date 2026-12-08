/* eslint-disable no-console */
/**
 * Production deployment, single pass (2026-12-06). Run ONLY after the final
 * retrieval bench validates (logs/bench-final.log, p95 target < 500ms):
 *
 *   node --env-file=../.env.local --import tsx scripts/index/deploy-production.ts
 *
 * Steps:
 *   1. push v2/0-bench to main (fast-forward — verified 82 ahead / 0 behind
 *      on 2026-12-06; aborts if the remote main has moved)
 *   2. upsert the worker env vars: EMBEDDING_BACKEND=nvidia, ENABLE_PG_FTS=1,
 *      NVIDIA_API_KEY (copied from local env — never printed). Railway
 *      redeploys automatically on variable upsert and on the main push.
 *   3. poll the newest deployment until SUCCESS/FAILED and report.
 *
 * Why nvidia pinning is NOT optional: without it the auto order prefers the
 * (now reloaded) OpenAI account for NEW rows — a different vector space than
 * the nemotron backbone, silently corrupting retrieval mixing.
 */
import { execSync } from 'child_process';

const TOKEN = process.env.RAILWAY_TOKEN;
const PROJECT = '69571967-f246-4bc0-bf91-4b8e29b18ab7';
const SERVICE = '1d0bd195-e6d3-458b-b76c-53254178e893';
const ENV = '950d9e13-4254-49d3-8580-0d57e6d86989';

async function gql(query: string): Promise<any> {
  const res = await fetch('https://backboard.railway.app/graphql/v2', {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(30000),
  });
  return res.json();
}

async function upsertVar(name: string, value: string) {
  const q = `mutation { variableUpsert(input: { projectId: "${PROJECT}", environmentId: "${ENV}", serviceId: "${SERVICE}", name: "${name}", value: ${JSON.stringify(value)} }) }`;
  const r = await gql(q);
  if (r.errors) throw new Error(`upsert ${name}: ${JSON.stringify(r.errors).slice(0, 200)}`);
  console.log(`env var ${name} upserted`);
}

async function main() {
  if (!TOKEN) throw new Error('RAILWAY_TOKEN missing from env');
  const nvidiaKey = process.env.NVIDIA_API_KEY;
  if (!nvidiaKey) throw new Error('NVIDIA_API_KEY missing from local env');

  // ---- step 0: verify main hasn't moved ----
  execSync('git fetch origin main', { stdio: 'inherit' });
  const behind = execSync('git rev-list --count v2/0-bench..origin/main').toString().trim();
  if (behind !== '0') {
    console.error(`ABORT: origin/main has ${behind} commits not in v2/0-bench — no longer a fast-forward. Human review required.`);
    process.exit(1);
  }

  // ---- step 1: push to main (triggers Railway auto-deploy of new code) ----
  console.log('pushing v2/0-bench to main (fast-forward)...');
  execSync('git push origin v2/0-bench:main', { stdio: 'inherit' });
  console.log('main updated — Railway auto-deploy triggered');

  // ---- step 2: env vars (second redeploy with correct config) ----
  await upsertVar('EMBEDDING_BACKEND', 'nvidia');
  await upsertVar('ENABLE_PG_FTS', '1');
  await upsertVar('NVIDIA_API_KEY', nvidiaKey);

  // ---- step 3: poll deployment ----
  const deadline = Date.now() + 20 * 60_000;
  for (;;) {
    const r = await gql(`{ deployments(input: { serviceId: "${SERVICE}" }, first: 1) { edges { node { id status createdAt meta } } } }`);
    const d = r.data?.deployments?.edges?.[0]?.node;
    console.log(`deployment ${d?.id?.slice(0, 8)} status=${d?.status} created=${d?.createdAt}`);
    if (d?.status === 'SUCCESS') { console.log('DEPLOYMENT SUCCESS'); break; }
    if (['FAILED', 'CRASHED', 'REMOVED'].includes(d?.status)) { console.error('DEPLOYMENT FAILED — check Railway logs'); process.exit(1); }
    if (Date.now() > deadline) { console.error('timeout waiting for deployment'); process.exit(1); }
    await new Promise(r2 => setTimeout(r2, 30_000));
  }
  process.exit(0);
}

main().catch(e => { console.error('FATAL', String(e).slice(0, 300)); process.exit(1); });
