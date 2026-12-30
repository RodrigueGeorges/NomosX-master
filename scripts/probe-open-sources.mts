/** Asks every free source one real question. $0, no database, no model.
 *  node --import tsx scripts/probe-open-sources.mts ["your query"] */
try { (process as any).loadEnvFile('.env.local'); } catch { /* optional */ }
const load = async (p: string): Promise<any> => { const m: any = await import(p); return m.default ?? m; };
const { OPEN_SOURCES, matchScore, searchOpenSources } = await load('../lib/agent/writer-v2/open-sources');
const { http } = await load('../lib/agent/writer-v2/http');
const { retractedLocally } = await load('../lib/agent/writer-v2/retractions');
const { openPage, readPage } = await load('../lib/agent/writer-v2/page-reader');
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
// The real path: search, open the page, keep what is close enough.
console.log('\nREADING');
for (const s of OPEN_SOURCES) {
  const key = s.key ? process.env[s.key] ?? '' : '';
  if (s.key && !key) continue;
  const page = (await s.find(query, http, key).catch(() => [])).find((p: any) => p.readAt || p.text.length < 600 && !p.url.includes('doi.org'));
  if (!page) continue;
  const at = page.readAt ?? page.url;
  const { text, reason } = await openPage(at);
  console.log(`${s.id.padEnd(17)} ${reason}, ${text.length} chars | ${at}${text ? `\n                  "${text.slice(0, 160).replace(/\s+/g, ' ')}"` : ''}`);
}
const kept = await searchOpenSources(query, { http, read: readPage, env: process.env, isRetracted: async (d: string) => retractedLocally(d) === true, log: console.log }, 4);
for (const p of kept) console.log(`KEPT  ${p.date ?? 'no date'} | ${p.publisher} | ${p.text.length} chars | ${p.title.slice(0, 80)}\n      "${p.text.slice(0, 160).replace(/\s+/g, ' ')}"`);
if (!kept.length) console.log('KEPT  nothing');
process.exit(0);
