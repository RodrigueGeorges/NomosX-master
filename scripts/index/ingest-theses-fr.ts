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

export function thesesQuery(q: string | undefined, since: string | undefined): string {
  const parts = [q ? `(${q})` : '*', 'status:(soutenue)'];
  if (since) parts.push(`dateSoutenance:([${since} TO *])`);
  return parts.join(' AND ');
}

async function main() {
  const q = thesesQuery(arg('q'), arg('since'));
  const size = Number(arg('page') ?? 100); const max = Number(arg('max') ?? 20000);
  const dry = process.argv.includes('--dry-run'); const probe = process.argv.includes('--probe');
  let total = 0;
  for (let debut = 0; debut < max; debut += size) {
    const url = `${API}?q=${encodeURIComponent(q)}&debut=${debut}&nombre=${size}&tri=dateDesc`;
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) { console.warn(`[theses.fr] HTTP ${res.status} at ${debut}`); break; }
    const body: any = await res.json();
    const hits: any[] = body?.theses ?? body?.results ?? body?.hits ?? [];
    if (probe) { console.log(`[theses.fr] totalHits=${body?.totalHits ?? body?.total ?? '?'} keys=${Object.keys(hits[0] ?? {}).join(',')}`); console.log(mapThesesFr(hits[0])); return; }
    const docs = hits.map(mapThesesFr).filter((d): d is NonNullable<typeof d> => !!d);
    if (!dry && docs.length) await upsertHarvested(docs, 'theses-fr');
    total += docs.length;
    if (hits.length < size) break;
    await sleep(500);
  }
  console.log(`[theses.fr] ${total} theses${dry ? ' (dry-run)' : ''}. Next: reembed-sources.ts`);
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
