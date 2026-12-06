/**
 * Ingest the OpenAlex snapshot (CC0, free, public S3 — no account, no key,
 * no metered API) into our own Source table, filtered to NomosX's scope.
 *
 * Why: the metered OpenAlex API is now $1 / 1k searches. The snapshot holds
 * the same data for $0. We keep only what a prospective think tank cites
 * (fields × years × abstract present × minimum signal), so the index stays
 * at a few million rows instead of ~476M. Embeddings are added afterwards
 * by scripts/reembed-sources.ts with the local EmbeddingGemma backend ($0).
 *
 * Incremental: the snapshot is partitioned by updated_date; --since only
 * downloads partitions newer than the last run. Upserts are idempotent on
 * the OpenAlex work id (the same id the live provider uses).
 *
 * Usage (on the worker / a box with disk + network, NOT in CI):
 *   npx tsx --env-file=.env.local scripts/index/ingest-openalex-snapshot.ts \
 *     --since 2026-01-01 [--fields econ,polsci,…] [--min-year 2010] [--max-parts 5] [--dry-run]
 */

import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';

const BUCKET = 'https://openalex.s3.amazonaws.com';
const headers = { 'User-Agent': 'NomosX-Index/1.0' };

/** OpenAlex field display names (primary_topic.field) kept by default. */
export const DEFAULT_FIELDS = new Set([
  'Economics, Econometrics and Finance',
  'Social Sciences',
  'Business, Management and Accounting',
  'Decision Sciences',
  'Environmental Science',
  'Energy',
  'Earth and Planetary Sciences',
  'Arts and Humanities', // history / political philosophy
  'Psychology',
  'Medicine', // public health — narrowed by minimum signal below
  'Computer Science', // AI governance, cyber
  'Engineering', // energy systems, infrastructure
  'Agricultural and Biological Sciences', // food security
]);

const KEEP_TYPES = new Set(['article', 'review', 'preprint', 'report', 'book-chapter', 'book', 'dissertation']);

export interface FilterOpts { fields: Set<string>; minYear: number }

/** Pure filter — the whole scope policy lives here (tested). */
export function keepWork(w: any, o: FilterOpts): boolean {
  if (!w || w.is_retracted || w.is_paratext) return false;
  // The snapshot licence is not a licence to redistribute every abstract.
  if (!['cc0', 'cc-by'].includes(w.primary_location?.license)) return false;
  if (!w.title || !w.abstract_inverted_index) return false; // no abstract → not retrievable, not citable
  if (!KEEP_TYPES.has(w.type)) return false;
  const year = Number(w.publication_year);
  if (!Number.isFinite(year) || year < o.minYear) return false;
  const field = w.primary_topic?.field?.display_name;
  if (!field || !o.fields.has(field)) return false;
  // Minimum signal: reports and recent work pass on scope alone (grey
  // literature is rarely cited); older articles need some citations.
  const cites = Number(w.cited_by_count ?? 0);
  const recent = year >= new Date().getUTCFullYear() - 2;
  if (w.type === 'report' || recent) return true;
  return cites >= (field === 'Medicine' ? 25 : 3);
}

export function partitionsSince(manifest: any, since: string): string[] {
  const entries: Array<{ url: string }> = manifest?.entries ?? manifest?.files ?? [];
  return entries
    .map(e => e.url)
    .filter(u => {
      const m = /updated_date=(\d{4}-\d{2}-\d{2})/.exec(u);
      return m ? m[1] >= since : false;
    })
    .map(u => u.replace(/^s3:\/\/openalex/, BUCKET));
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export function workLimit(args: string[]): number {
  const i = args.indexOf('--max-works');
  if (i === -1) return Infinity;
  const n = Number(args[i + 1]);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('--max-works requires a positive integer');
  return n;
}

async function* streamWorks(url: string): AsyncGenerator<any> {
  const res = await fetch(url, { headers });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} on ${url}`);
  const rl = createInterface({ input: Readable.fromWeb(res.body as any).pipe(createGunzip()), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    try { yield JSON.parse(line); } catch { /* skip corrupt line */ }
  }
}

async function main() {
  const since = arg('since') ?? '2026-01-01';
  const minYear = Number(arg('min-year') ?? 2010);
  const maxParts = Number(arg('max-parts') ?? Infinity);
  const maxWorks = workLimit(process.argv);
  const dry = process.argv.includes('--dry-run');
  const fields = arg('fields') ? new Set(arg('fields')!.split(',').map(s => s.trim())) : DEFAULT_FIELDS;

  const manifestResponse = await fetch(`${BUCKET}/data/jsonl/works/manifest.json`, { headers });
  if (!manifestResponse.ok) throw new Error(`OpenAlex manifest HTTP ${manifestResponse.status}`);
  const manifest = await manifestResponse.json();
  const parts = partitionsSince(manifest, since).slice(0, maxParts);
  console.log(`[ingest] ${parts.length} part files since ${since}`);

  const { normalizeOpenAlexWork } = await import('../../lib/providers/openalex');
  const { prisma } = await import('../../lib/db');
  let seen = 0, kept = 0;
  let inserted = 0;
  const insertOnly = process.argv.includes('--insert-only');
  let batch: any[] = [];

  const flush = async () => {
    if (!batch.length || dry) { batch = []; return; }
    const rows = batch.map(w => {
      const s = normalizeOpenAlexWork(w);
      const data = {
        provider: 'openalex', type: w.type === 'report' ? 'report' : 'paper',
        title: String(s.title).slice(0, 1000), abstract: s.abstract ? String(s.abstract).slice(0, 8000) : null,
        year: s.year, doi: s.doi, url: s.url, pdfUrl: s.pdfUrl, oaStatus: s.oaStatus,
        topics: s.topics, jelCodes: [], citationCount: s.citationCount,
        documentType: w.type ?? null, publishedDate: w.publication_date ? new Date(w.publication_date) : null,
        language: w.language ?? null,
        raw: { authors: s.authors.slice(0, 20), institutions: s.institutions.slice(0, 20), license: w.primary_location.license, licenseId: w.primary_location.license_id, ingest: 'openalex-snapshot' } as any,
        lastSyncedAt: new Date(),
      };
      return { id: s.id, ...data };
    });
    if (insertOnly) {
      const { count } = await prisma.source.createMany({ data: rows, skipDuplicates: true });
      inserted += count;
    } else {
      await prisma.$transaction(rows.map(({ id, ...data }) =>
        prisma.source.upsert({ where: { id }, update: data, create: { id, ...data } })));
    }
    batch = [];
  };

  for (const [i, url] of parts.entries()) {
    for await (const w of streamWorks(url)) {
      seen++;
      if (!keepWork(w, { fields, minYear })) continue;
      kept++;
      batch.push(w);
      if (batch.length >= 200) await flush();
      if (kept >= maxWorks) break;
    }
    await flush();
    console.log(`[ingest] part ${i + 1}/${parts.length} — seen ${seen}, kept ${kept} (${((kept / Math.max(seen, 1)) * 100).toFixed(1)}%)`);
    if (kept >= maxWorks) break;
  }
  console.log(`[ingest] done: ${kept} selected, ${dry ? '0 written (dry-run)' : insertOnly ? `${inserted} inserted` : `${kept} upserted`}.`);
  await prisma.$disconnect();
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
