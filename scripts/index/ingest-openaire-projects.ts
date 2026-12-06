/**
 * OpenAIRE Graph projects → NomosX index (CC BY 4.0).
 * Download project.tar from the latest OpenAIRE Graph dump on Zenodo, then:
 *   mkdir -p /data/openaire && tar xf project.tar -C /data/openaire
 *   npx tsx scripts/index/ingest-openaire-projects.ts --dir /data/openaire [--since 2018-01-01] [--funders EC,ANR,NSF] [--dry-run]
 */
import { createReadStream, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { mapOpenAireProject } from '../../lib/index/sources';
import { upsertHarvested } from '../../lib/index/upsert';

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const walk = (d: string): string[] => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

export function keepProject(p: any, since: string | undefined, funders: string[] | undefined): boolean {
  if (since && (p?.endDate ?? '9999') < since) return false; // still running or ended after `since`
  if (funders) { const f = (p?.fundings ?? []).map((x: any) => String(x?.shortName ?? '').toUpperCase()); if (!f.some((x: string) => funders.includes(x))) return false; }
  return !!p?.summary || !!p?.title;
}

async function main() {
  const dir = arg('dir'); if (!dir) throw new Error('--dir required');
  const since = arg('since'); const funders = arg('funders')?.toUpperCase().split(',');
  const dry = process.argv.includes('--dry-run');
  let seen = 0, kept = 0; let batch: any[] = [];
  const flush = async () => { if (batch.length && !dry) await upsertHarvested(batch, 'openaire-projects'); batch = []; };
  for (const file of walk(dir).filter(f => /\.json(\.gz)?$/.test(f))) {
    const input = file.endsWith('.gz') ? createReadStream(file).pipe(createGunzip()) : createReadStream(file);
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (!line) continue; seen++;
      let p: any; try { p = JSON.parse(line); } catch { continue; }
      if (!keepProject(p, since, funders)) continue;
      const d = mapOpenAireProject(p); if (!d) continue;
      kept++; batch.push(d); if (batch.length >= 200) await flush();
    }
  }
  await flush();
  console.log(`[openaire] ${kept}/${seen} projects${dry ? ' (dry-run)' : ''}`);
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
