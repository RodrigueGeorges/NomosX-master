/**
 * Ingest the ECB speeches dataset (official, free, monthly CSV, all speeches
 * with full text) into our own Source table as grey literature.
 * Note: the BIS central bankers' speeches dump is NON-COMMERCIAL only —
 * deliberately not ingested here; NomosX is a product.
 *
 *   npx tsx --env-file=.env.local scripts/index/ingest-ecb-speeches.ts [--file local.csv] [--since 2015-01-01] [--dry-run]
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const ECB_CSV = 'https://www.ecb.europa.eu/press/key/shared/data/all_ECB_speeches.csv';

/** Pure parser — delimiter detected from the header ('|' today, ',' tolerated). */
export function parseEcbCsv(text: string): Array<{ date: string; speakers: string; title: string; subtitle: string; contents: string }> {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const header = lines.shift() ?? '';
  const delim = header.includes('|') ? '|' : ',';
  const cols = header.split(delim).map(c => c.trim().toLowerCase());
  const at = (n: string) => cols.indexOf(n);
  const out: Array<{ date: string; speakers: string; title: string; subtitle: string; contents: string }> = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const f = line.split(delim);
    // contents may itself contain the delimiter → rejoin the tail
    const ci = at('contents');
    const contents = ci >= 0 ? f.slice(ci).join(delim) : '';
    const row = { date: f[at('date')] ?? '', speakers: f[at('speakers')] ?? '', title: f[at('title')] ?? '', subtitle: f[at('subtitle')] ?? '', contents };
    if (/^\d{4}-\d{2}-\d{2}/.test(row.date) && row.title.trim()) out.push(row);
  }
  return out;
}

export function ecbSourceId(date: string, title: string): string {
  return `ecb-speech:${date}:${createHash('md5').update(title).digest('hex').slice(0, 10)}`;
}

function arg(n: string) { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; }

async function main() {
  const since = arg('since') ?? '2015-01-01';
  const dry = process.argv.includes('--dry-run');
  const text = arg('file') ? readFileSync(arg('file')!, 'utf8') : await (await fetch(ECB_CSV)).text();
  const rows = parseEcbCsv(text).filter(r => r.date >= since);
  console.log(`[ecb] ${rows.length} speeches since ${since}`);
  if (dry) return;
  const { prisma } = await import('../../lib/db');
  for (let i = 0; i < rows.length; i += 100) {
    await prisma.$transaction(rows.slice(i, i + 100).map(r => {
      const id = ecbSourceId(r.date, r.title);
      const data = {
        provider: 'ecb-speeches', type: 'speech', title: r.title.trim().slice(0, 1000),
        abstract: `${r.subtitle ? r.subtitle.trim() + ' — ' : ''}${r.contents.trim()}`.slice(0, 8000),
        year: Number(r.date.slice(0, 4)), url: 'https://www.ecb.europa.eu/press/key/html/index.en.html',
        topics: ['monetary policy'], jelCodes: [], documentType: 'speech', issuer: 'ECB', issuerType: 'economic',
        publishedDate: new Date(r.date), language: 'en',
        raw: { authors: r.speakers.split(/,|;/).map(n => ({ name: n.trim() })).filter(a => a.name), ingest: 'ecb-speeches' } as any,
      };
      return prisma.source.upsert({ where: { id }, update: data, create: { id, ...data } });
    }));
  }
  console.log('[ecb] done. Next: scripts/reembed-sources.ts with EMBEDDING_BACKEND=local.');
  await prisma.$disconnect();
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
