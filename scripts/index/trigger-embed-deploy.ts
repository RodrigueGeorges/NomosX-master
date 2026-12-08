import { execSync } from 'child_process';
const TOKEN = process.env.RAILWAY_TOKEN;
const API = 'https://backboard.railway.app/graphql/v2';
const PROJECT = '69571967-f246-4bc0-bf91-4b8e29b18ab7';
const ENV = '950d9e13-4254-49d3-8580-0d57e6d86989';
const SERVICE = '5d36915c-6f33-4b6a-b445-94eddcf7d666';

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
  // state: service instance config + latest deployment
  const st = await gql(`query($s:String!,$e:String!){ serviceInstance(serviceId:$s, environmentId:$e){ serviceName source { repo } rootDirectory healthcheckPath } }`, { s: SERVICE, e: ENV }).catch(e => ({ err: e.message.slice(0, 200) }));
  console.log('instance:', JSON.stringify(st).slice(0, 300));
  // ensure root directory + healthcheck (String! typing confirmed)
  await gql(`mutation($s:String!,$e:String!){ serviceInstanceUpdate(serviceId:$s, environmentId:$e, input:{ rootDirectory:"services/embed", healthcheckPath:"/healthz", healthcheckTimeout:900, restartPolicyType:ON_FAILURE, numReplicas:1 }) }`, { s: SERVICE, e: ENV })
    .then(() => console.log('instance config OK'))
    .catch(e => console.log('instance config err:', e.message.slice(0, 200)));
  // trigger deploy
  const dep = await gql(`mutation($s:String!,$e:String!){ serviceInstanceDeploy(serviceId:$s, environmentId:$e) }`, { s: SERVICE, e: ENV }).catch(e => ({ err: e.message.slice(0, 300) }));
  console.log('deploy:', JSON.stringify(dep).slice(0, 300));
  process.exit(0);
}
main().catch(e => { console.error(e.message ?? e); process.exit(1); });
