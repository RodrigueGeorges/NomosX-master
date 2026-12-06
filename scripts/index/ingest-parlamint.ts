/**
 * ParlaMint (CC BY 4.0, CLARIN.SI) → NomosX index: substantive speeches with
 * speaker, party and coalition/opposition status — the actor-position signal.
 * Download the ParlaMint plain-text corpora (or the English MT version) from
 * CLARIN.SI, extract, then:
 *   npx tsx scripts/index/ingest-parlamint.ts --dir /data/ParlaMint [--countries FR,DE,GB] [--since 2020-01-01] [--min-words 400] [--dry-run]
 * Expects per-day pairs: <name>.txt + <name>-meta.tsv (standard ParlaMint layout).
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parlamintSpeeches, parseTsv } from '../../lib/index/sources';
import { upsertHarvested } from '../../lib/index/upsert';

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const walk = (d: string): string[] => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

async function main() {
  const dir = arg('dir'); if (!dir) throw new Error('--dir required');
  const countries = arg('countries')?.toUpperCase().split(',');
  const since = arg('since'); const minWords = Number(arg('min-words') ?? 400);
  const dry = process.argv.includes('--dry-run');
  let days = 0, total = 0;
  for (const txt of walk(dir).filter(f => f.endsWith('.txt') && !f.endsWith('-meta.txt'))) {
    const m = /ParlaMint-([A-Z]{2}(?:-[A-Z]{2})?)(?:-en)?_(\d{4}-\d{2}-\d{2})/.exec(txt); if (!m) continue;
    const [, country, date] = m;
    if (countries && !countries.includes(country)) continue;
    if (since && date < since) continue;
    const metaFile = txt.replace(/\.txt$/, '-meta.tsv'); if (!existsSync(metaFile)) continue;
    const docs = parlamintSpeeches(readFileSync(txt, 'utf8'), parseTsv(readFileSync(metaFile, 'utf8')), country, minWords);
    if (!dry) for (let i = 0; i < docs.length; i += 200) await upsertHarvested(docs.slice(i, i + 200), 'parlamint');
    days++; total += docs.length;
  }
  console.log(`[parlamint] ${days} sitting days, ${total} speeches${dry ? ' (dry-run)' : ''}`);
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
