import type { HarvestedDoc } from './harvest';
import { toSourceData } from './harvest';

/** Idempotent batch upsert into Source. A DOI already held under another id is skipped (no duplicate rows). */
export async function upsertHarvested(docs: HarvestedDoc[], ingest: string): Promise<{ written: number; dupDoi: number }> {
  if (!docs.length) return { written: 0, dupDoi: 0 };
  const { prisma } = await import('../db');
  const dois = docs.map(d => d.doi).filter((d): d is string => !!d);
  const held = dois.length
    ? new Map((await prisma.source.findMany({ where: { doi: { in: dois } }, select: { id: true, doi: true } })).map((r: { id: string; doi: string | null }) => [r.doi!, r.id] as [string, string]))
    : new Map<string, string>();
  const keep = docs.filter(d => !d.doi || !held.has(d.doi) || held.get(d.doi) === d.id);
  await prisma.$transaction(keep.map(d => {
    const data = toSourceData(d, ingest) as any;
    return prisma.source.upsert({ where: { id: d.id }, update: data, create: { id: d.id, ...data } });
  }));
  return { written: keep.length, dupDoi: docs.length - keep.length };
}
