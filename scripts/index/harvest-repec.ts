/**
 * RePEc → NomosX index. Crawls ReDIF archives (Guilford protocol): the
 * RePEc:all directory lists every archive template; each archive URL is an
 * HTTP directory of series folders holding *.rdf templates.
 *   --archives nbr,imf,bis,ecb,fip,boe,bfr,cpr,oec,wbk,ces,iza   (default: the policy-relevant set)
 *   --all-url https://all.repec.org/RePEc/all/                    RePEc:all location (env REPEC_ALL_URL)
 *   --max-files 2000 --delay 500 --probe --dry-run
 */
import { archiveUrl, dirListing, parseReDIF, redifToDoc } from '../../lib/index/sources';
import { upsertHarvested } from '../../lib/index/upsert';

const DEFAULT_ARCHIVES = ['nbr', 'imf', 'bis', 'ecb', 'fip', 'fed', 'boe', 'bfr', 'bdi', 'bde', 'cpr', 'oec', 'wbk', 'ces', 'iza', 'ess', 'cii', 'pie', 'bru'];
const UA = 'NomosX-Index/1.0 (+research harvester)';
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const get = async (u: string) => { try { const r = await fetch(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30_000) }); return r.ok ? await r.text() : null; } catch { return null; } };

async function main() {
  const allUrl = arg('all-url') ?? process.env.REPEC_ALL_URL ?? 'https://all.repec.org/RePEc/all/';
  const wanted = (arg('archives')?.split(',') ?? DEFAULT_ARCHIVES).map(a => a.toLowerCase());
  const maxFiles = Number(arg('max-files') ?? 2000); const delay = Number(arg('delay') ?? 500);
  const dry = process.argv.includes('--dry-run');
  const index = await get(allUrl); if (!index) throw new Error(`cannot list ${allUrl}`);
  const archives: Array<{ handle: string; url: string; name: string }> = [];
  for (const f of dirListing(index, allUrl).rdfs) {
    const txt = await get(f); if (!txt) continue;
    for (const t of parseReDIF(txt)) { const a = archiveUrl(t); if (a && wanted.includes(a.handle.replace(/^repec:/i, '').toLowerCase())) archives.push(a); }
  }
  console.log(`[repec] ${archives.length}/${wanted.length} archives resolved: ${archives.map(a => a.handle).join(', ')}`);
  if (process.argv.includes('--probe')) return;
  for (const a of archives) {
    const queue = [a.url]; const seen = new Set<string>(); let files = 0, docs = 0;
    while (queue.length && files < maxFiles) {
      const u = queue.shift()!; if (seen.has(u)) continue; seen.add(u);
      if (/\.(rdf|redif)$/i.test(u)) {
        const txt = await get(u); files++; await sleep(delay); if (!txt) continue;
        const batch = parseReDIF(txt).map(t => redifToDoc(t, a.name)).filter((d): d is NonNullable<typeof d> => !!d);
        if (!dry && batch.length) await upsertHarvested(batch, `repec:${a.handle}`);
        docs += batch.length; continue;
      }
      const html = await get(u); await sleep(delay); if (!html) continue;
      const { dirs, rdfs } = dirListing(html, u);
      queue.push(...rdfs, ...dirs.filter(d => d.startsWith(a.url)));
    }
    console.log(`[repec] ${a.handle} (${a.name}): ${files} files, ${docs} items${dry ? ' (dry-run)' : ''}`);
  }
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
