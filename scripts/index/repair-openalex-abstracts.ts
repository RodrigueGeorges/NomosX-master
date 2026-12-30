/* eslint-disable no-console */
/**
 * Repairs OpenAlex abstracts stored as word lists (bug in invertedIndexToText,
 * fixed 2026-12-30: each word was kept once, so "was not reversed" could be
 * stored as "was reversed"). Fetches the exact abstract again, 50 papers per
 * request, and drops the old vector. The tag is set, not NULL: embed-backbone.ts
 * skips NULL tags, and recomputes any other one.
 *
 * Counts only, unless --apply is given. Resume-safe: a repaired row no longer
 * looks damaged. A paper OpenAlex no longer serves is left as it is, and the
 * writer refuses it.
 *
 *   node --env-file=.env.local --import tsx scripts/index/repair-openalex-abstracts.ts [--apply] [--max 5000]
 */
import { prisma } from '../../lib/db';
import { invertedIndexToText, isWordListAbstract } from '../../lib/text';
import { fetchOpenAlexJson } from '../../lib/providers/openalex';

const PAGE = 1000;
const BATCH = 50;
const apply = process.argv.includes('--apply');
const i = process.argv.indexOf('--max');
const max = i > 0 ? Number(process.argv[i + 1]) : Infinity;
if (!(max > 0)) { console.error('--max must be a positive number'); process.exit(2); }

const workId = (id: string) => /W\d+/.exec(id)?.[0] ?? null;

async function repair(ids: string[]): Promise<number> {
  const byWork = new Map(ids.flatMap(id => { const w = workId(id); return w ? [[w, id] as const] : []; }));
  if (!byWork.size) return 0;
  const url = `https://api.openalex.org/works?filter=openalex:${[...byWork.keys()].join('|')}&select=id,abstract_inverted_index&per-page=${BATCH}`;
  const data = await fetchOpenAlexJson<{ results?: Array<{ id: string; abstract_inverted_index?: Record<string, number[]> }> }>(url);
  if (!data) throw new Error('OpenAlex refused the request (quota or network). Run again later: finished rows are kept.');
  let done = 0;
  for (const w of data.results ?? []) {
    const id = byWork.get(workId(w.id) ?? '');
    const abstract = invertedIndexToText(w.abstract_inverted_index);
    if (!id || !abstract) continue;
    done += await prisma.$executeRaw`UPDATE "Source" SET abstract = ${abstract.replace(/\u0000/g, '').slice(0, 8000)}, embedding = NULL, embeddings = '{}', "embeddingModel" = 'pending:abstract-repaired' WHERE id = ${id}`;
  }
  return done;
}

async function main() {
  let cursor = '';
  let seen = 0, damaged = 0, fixed = 0;
  for (;;) {
    const rows = await prisma.source.findMany({ where: { provider: 'openalex', deletedAt: null, id: { gt: cursor } }, select: { id: true, abstract: true }, orderBy: { id: 'asc' }, take: PAGE });
    if (!rows.length) break;
    cursor = rows[rows.length - 1].id;
    seen += rows.length;
    const bad = rows.filter(r => isWordListAbstract(r.abstract)).map(r => r.id);
    damaged += bad.length;
    if (apply) for (let k = 0; k < bad.length && fixed < max; k += BATCH) fixed += await repair(bad.slice(k, k + BATCH));
    if (seen % 50_000 < PAGE) console.log(`[repair] ${seen} read, ${damaged} damaged, ${fixed} repaired`);
    if (apply && fixed >= max) break;
  }
  console.log(`[repair] DONE: ${seen} OpenAlex rows read, ${damaged} damaged, ${fixed} repaired${apply ? '' : ' (count only, nothing written)'}`);
  await prisma.$disconnect();
}

main().catch(e => { console.error(`[repair] STOP: ${(e as Error).message}`); process.exit(1); });
