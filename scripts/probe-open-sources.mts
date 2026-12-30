/** Asks every free source one real question. $0, no database, no model.
 *  node --import tsx scripts/probe-open-sources.mts ["your query"] */
try { (process as any).loadEnvFile('.env.local'); } catch { /* optional */ }
const load = async (p: string): Promise<any> => { const m: any = await import(p); return m.default ?? m; };
const { OPEN_SOURCES, matchScore } = await load('../lib/agent/writer-v2/open-sources');
const { http } = await load('../lib/agent/writer-v2/http');
const { retractedLocally } = await load('../lib/agent/writer-v2/retractions');
const query = process.argv[2] ?? 'climate change energy policy';
for (const s of OPEN_SOURCES) {
  const key = s.key ? process.env[s.key] ?? '' : '';
  if (s.key && !key) { console.log(`SKIP  ${s.id.padEnd(17)} free key missing: ${s.key}`); continue; }
  const t0 = Date.now();
  try {
    const pages = await s.find(query, http, key);
    const ok = pages.filter((p: any) => p.title && /^https?:/.test(p.url ?? ''));
    console.log(`${ok.length ? 'OK   ' : 'EMPTY'} ${s.id.padEnd(17)} ${ok.length} results, ${Date.now() - t0} ms${ok[0] ? ` | ${ok[0].date ?? 'no date'} | ${ok[0].text.length} chars | match ${matchScore(query, ok[0]).toFixed(2)} | ${ok[0].title.slice(0, 70)}` : ''}`);
  } catch (e) { console.log(`FAIL  ${s.id.padEnd(17)} ${((e as Error).message ?? '').split(/https?:/)[0].slice(0, 100)}`); }
}
const known = retractedLocally('10.1016/S0140-6736(97)11096-0');
console.log(`${known === null ? 'SKIP ' : known ? 'OK   ' : 'FAIL '} retraction-watch  ${known === null ? 'no local copy' : known ? 'a known retraction is found' : 'a known retraction is missing'}`);
const { replicationsLocally } = await load('../lib/agent/writer-v2/replications');
const rep = replicationsLocally('10.1037/h0093718');
console.log(`${rep === null ? 'SKIP ' : rep ? 'OK   ' : 'FAIL '} flora             ${rep === null ? 'no local copy' : rep ? `a known replication is found (${rep.successful} successful, ${rep.failed} failed, ${rep.mixed} mixed)` : 'a known replication is missing'}`);
process.exit(0);
