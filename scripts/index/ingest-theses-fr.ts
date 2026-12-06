/**
 * theses.fr → NomosX index (ABES search API, Licence Ouverte).
 *   --q "économie OR politique"   Lucene query (default: all defended theses)
 *   --since 2015-01-01             dateSoutenance lower bound
 *   --max 20000 --page 100 --probe --dry-run
 */
import { mapThesesFr } from '../../lib/index/sources';
import { upsertHarvested } from '../../lib/index/upsert';

const API = process.env.THESES_FR_API ?? 'https://theses.fr/api/v1/theses/recherche/';
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const headers = { 'User-Agent': 'NomosX-Index/1.0', Accept: 'application/json' };

// Conservative for ABES: honour every disallow, even in other agents' groups.
export function thesesPolicy(text: string) {
  const lines = text.split(/\r?\n/).map(l => l.split('#')[0].trim());
  const denied = lines.flatMap(l => l.match(/^disallow:\s*(\S+)/i)?.[1] ?? []);
  const delays = lines.flatMap(l => l.match(/^crawl-delay:\s*([\d.]+)$/i)?.[1] ?? []).map(Number);
  return {
    delay: 1000 * Math.max(5, ...delays),
    allows: (path: string) => !denied.some(pattern => path.startsWith(pattern.split(/[*$]/)[0])),
  };
}

export function thesesQuery(q: string | undefined, since: string | undefined): string {
  const parts = [q ? `(${q})` : '*', 'status:(soutenue)'];
  if (since) parts.push(`dateSoutenance:([${since} TO *])`);
  return parts.join(' AND ');
}

async function main() {
  const q = thesesQuery(arg('q'), arg('since'));
  const size = Number(arg('page') ?? 100); const max = Number(arg('max') ?? 20000);
  const dry = process.argv.includes('--dry-run'); const probe = process.argv.includes('--probe');
  if (![size, max].every(n => Number.isSafeInteger(n) && n > 0)) throw Error('Expected positive --page and --max');
  const robots = await fetch(new URL('/robots.txt', API), { headers: { 'User-Agent': headers['User-Agent'] }, redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (!robots.ok) throw Error(`robots.txt HTTP ${robots.status}; no harvest`);
  const policy = thesesPolicy(await robots.text());
  const seen = new Set<string>();
  let priorPage = new Set<string>();
  let total = 0;
  for (let debut = 0; debut < max; debut += size) {
    const requested = Math.min(size, max - debut);
    const url = new URL(`${API}?q=${encodeURIComponent(q)}&debut=${debut}&nombre=${requested}&tri=dateDesc`);
    if (!policy.allows(url.pathname + url.search)) throw Error('API disallowed by robots.txt');
    await sleep(policy.delay);
    const res = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw Error(`[theses.fr] HTTP ${res.status} at offset ${debut}; stopped`);
    const body: any = await res.json();
    const hits: any[] = body?.theses;
    if (!Array.isArray(hits) || hits.length > requested) throw Error('Unexpected theses.fr page shape or size');
    const mapped = hits.map(mapThesesFr).filter((d): d is NonNullable<typeof d> => !!d);
    const docs = mapped.filter(d => policy.allows(new URL(d.url!).pathname) && !seen.has(d.id) && !!seen.add(d.id));
    if (probe) { console.log(`[theses.fr] totalHits=${body.totalHits} returned=${hits.length} eligible=${docs.length} doi=${docs.filter(d=>d.doi).length} abstract=${docs.filter(d=>d.abstract).length}`); return; }
    if (debut && mapped.length && mapped.every(d => priorPage.has(d.id))) throw Error(`Repeated page at offset ${debut}`);
    priorPage = new Set(mapped.map(d => d.id));
    if (!dry && docs.length) await upsertHarvested(docs, 'theses-fr');
    total += docs.length;
    if (hits.length < requested) break;
  }
  console.log(`[theses.fr] ${total} theses${dry ? ' (dry-run)' : ''}. Next: reembed-sources.ts`);
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
