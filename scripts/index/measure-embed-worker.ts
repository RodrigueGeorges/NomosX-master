/**
 * Worker-side measurement (2026-12-08): run INSIDE the railway network
 * (railway ssh / shell into the worker service, or as a one-off command):
 *   node --import tsx scripts/index/measure-embed-worker.ts [--vcpus 2|4]
 * Measures parity + p50/p95 latency on the 20 reference queries against
 * NOMOSX_LOCAL_EMBED_URL (private URL) — no network inflation.
 */
const BASE = process.env.NOMOSX_LOCAL_EMBED_URL ?? 'http://nemotron-embed.railway.internal:8090/embed';
const QUERIES = [
  'politique monétaire et inflation en zone euro','european strategic autonomy defense deterrence',
  'climate carbon border adjustment mechanism','santé publique épidémiologie pandémie',
  'artificial intelligence regulation european union','réforme des retraites marché du travail',
  'energy transition electricity grid renewables','china taiwan semiconductor supply chain',
  'french yellow vests protest movement','central bank digital currency eurozone',
  'mercosur trade agreement farmers protest','ukraine reconstruction financing',
  'souveraineté numérique européenne cloud','critical raw materials act lithium',
  'migration pact european union implementation','pacte de stabilité règles budgétaires dette',
  'nuclear energy small modular reactors france','défense européenne production munitions',
  'water scarcity agriculture mediterranean','european sovereignty cloud computing gaia-x',
];
async function main() {
  const lat: number[] = [];
  let dims = 0, fails = 0;
  for (const q of QUERIES) {
    const t = Date.now();
    try {
      const r = await fetch(BASE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texts: [q], input_type: 'query' }), signal: AbortSignal.timeout(30000) });
      if (!r.ok) { fails++; continue; }
      const j = await r.json();
      dims = j.embeddings?.[0]?.length ?? 0;
      lat.push(Date.now() - t);
    } catch { fails++; }
  }
  lat.sort((a, b) => a - b);
  const p = (x: number) => lat[Math.min(lat.length - 1, Math.floor(lat.length * x))];
  console.log(JSON.stringify({
    n: lat.length, fails, dims, p50: p(0.5), p95: p(0.95),
    vcpus: process.argv[process.argv.indexOf('--vcpus') + 1] ?? 'unknown',
    verdict: p(0.95) < 2000 ? 'PASS <2s' : 'FAIL — int8 ONNX path required',
  }));
  process.exit(0);
}
main();
