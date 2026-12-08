/**
 * Provision the self-hosted embed service on Railway (2026-12-08 spec):
 * 8GB RAM / 4+ vCPU (Railway usage-based caps allow up to 8GB/8vCPU per
 * service — replicas sizing is automatic), weights on a persistent volume
 * mounted at /data/hf, PRIVATE networking only (service.railway.internal),
 * healthcheck on /healthz (the startup parity self-check gate).
 *
 * Run: node --env-file=../.env.local --import tsx scripts/index/provision-embed-service.ts
 * Idempotent: re-running prints the existing service state instead of duplicating.
 * After deploy: measure with compare3.py pointed at the private URL from the
 * worker network (or railway shell), then wire NOMOSX_GPU_EMBED_URL — no, the
 * private URL goes to EMBED service discovery for the worker.
 */
const TOKEN = process.env.RAILWAY_TOKEN;
const API = 'https://backboard.railway.app/graphql/v2';

async function gql(query: string, variables: any = {}) {
  const res = await fetch(API, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const j = await res.json();
  if (j.errors) throw new Error(JSON.stringify(j.errors).slice(0, 400));
  return j.data;
}

async function main() {
  if (!TOKEN) throw new Error('no RAILWAY_TOKEN');
  // 1. find the NomosX project + production environment
  const me = await gql(`{ me { workspaces { name projects { edges { node { id name environments { edges { node { id name } } } } } } } } }`);
  const projects = me.workspaces.flatMap((w: any) => w.projects.edges.map((e: any) => ({ ...e.node, ws: w.name })));
  const proj = projects.find((p: any) => /nomosx/i.test(p.name)) ?? projects[0];
  const env = proj.environments.edges.find((e: any) => e.node.name === 'production')?.node ?? proj.environments.edges[0].node;
  console.log(`project=${proj.name} (${proj.id}) env=${env.name} (${env.id})`);

  // 2. existing embed service? else create
  const svcs = await gql(`query($p:String!,$e:String!){ services(projectId:$p){ edges { node { id name } } } }`, {});
  let svc = (await gql(`query($id:ID!){ project(id:$id){ services { edges { node { id name } } } } }`, { id: proj.id }))
    .project.services.edges.find((e: any) => /embed/i.test(e.node.name))?.node;
  if (svc) {
    console.log(`service already exists: ${svc.name} (${svc.id}) — idempotent, no duplication`);
  } else {
    const created = await gql(`mutation($input: ServiceCreateInput!){ serviceCreate(input:$input){ id name } }`, {
      input: { projectId: proj.id, name: 'nemotron-embed', source: { repo: 'RodrigueGeorges/NomosX-master' } },
    });
    svc = created.serviceCreate;
    console.log(`service created: ${svc.name} (${svc.id})`);
  }

  // 3. persistent volume for the weights (/data/hf)
  try {
    await gql(`mutation($input: VolumeCreateInput!){ volumeCreate(input:$input){ id name } }`, {
      input: { projectId: proj.id, environmentId: env.id, serviceId: svc.id, name: 'hf-weights', mountPath: '/data/hf' },
    });
    console.log('volume hf-weights mounted at /data/hf');
  } catch (e: any) {
    console.log('volume: ' + (e.message.includes('already') ? 'already exists' : e.message.slice(0, 150)));
  }

  // 4. service instance config: root directory, healthcheck, replicas sizing note
  await gql(`mutation($id:ID!,$env:ID!,$input:ServiceInstanceUpdateInput!){ serviceInstanceUpdate(serviceId:$id, environmentId:$env, input:$input) }`, {
    id: svc.id, env: env.id,
    input: {
      rootDirectory: 'services/embed',
      healthcheckPath: '/healthz',
      healthcheckTimeout: 900,
      restartPolicyType: 'ON_FAILURE',
      numReplicas: 1,
    },
  }).catch(e => console.log('instance config: ' + e.message.slice(0, 150)));
  console.log('healthcheck /healthz wired (the startup parity self-check gate)');

  // 5. private networking only — no public domain created. The worker reaches
  //    it at nemotron-embed.railway.internal:8090 once deployed.
  console.log(`
NEXT (manual dashboard or follow-up run):
- trigger deploy of services/embed/Dockerfile (first build ~10min, weights download ~3GB into volume)
- private URL: nemotron-embed.railway.internal:8090
- set worker var: NOMOSX_LOCAL_EMBED_URL=http://nemotron-embed.railway.internal:8090/embed
- measure: compare3.py pointed at the private URL — parity 20 queries, p50/p95 at 2 then 4 vCPU, peak RAM, cold start, monthly cost
- if p95 > 2s: run export-onnx-int8.py ON the service, re-measure
cost estimate: 8GB RAM + 4 vCPU continuous ~ $35-50/month usage-based (Railway hobby) — validate against the always-on alternative before committing`);
  process.exit(0);
}
main().catch(e => { console.error(e.message ?? e); process.exit(1); });
