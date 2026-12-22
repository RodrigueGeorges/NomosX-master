/**
 * Re-download the real full texts of the v13 corpus into SourceChunk
 * (directive 2026-12-21): the existing chunks ARE the truncated head —
 * max 8000 chars, 9/18 sources empty. Verification must run against the
 * full document including methodology/results/discussion.
 */
import { readFileSync, writeFileSync } from 'node:fs';

async function main() {
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf-8'));
  const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];
  const realIds = topSourceIds.filter(id => !id.startsWith('foundational:'));
  const { prisma } = await import('../lib/db');
  const { getFullText, storeSourceChunks } = await import('../lib/agent/reader-agent-v3');

  const outcomes: Array<{ id: string; chars: number; depth: string; chunks: number; error?: string }> = [];
  for (const id of realIds) {
    const src = await prisma.source.findUnique({ where: { id } });
    if (!src) { outcomes.push({ id, chars: 0, depth: 'missing-row', chunks: 0 }); continue; }
    try {
      const r = await getFullText(src);
      if (r.depth === 'full_text' && r.text.length > 500) {
        await prisma.sourceChunk.deleteMany({ where: { sourceId: id } });
        const chunks = await storeSourceChunks(id, r.text);
        outcomes.push({ id, chars: r.text.length, depth: r.depth, chunks });
        console.log(`${id.slice(0, 50)} → ${r.text.length} chars, ${chunks} chunks (${r.extractor})`);
      } else {
        outcomes.push({ id, chars: r.text.length, depth: r.depth, chunks: 0, error: 'abstract-only after cascade' });
        console.log(`${id.slice(0, 50)} → ABSTRACT-ONLY (${r.text.length} chars) — cascade exhausted`);
      }
    } catch (e) {
      outcomes.push({ id, chars: 0, depth: 'error', chunks: 0, error: (e as Error).message?.slice(0, 120) });
      console.log(`${id.slice(0, 50)} → ERROR ${(e as Error).message?.slice(0, 80)}`);
    }
  }
  writeFileSync('scripts/v13-redownload-report.json', JSON.stringify(outcomes, null, 1));
  const full = outcomes.filter(o => o.chunks > 0).length;
  console.log(`\n${full}/${realIds.length} sources with fresh full text in SourceChunk`);
  process.exit(0);
}
main().catch(e => { console.error('fatal', e); process.exit(1); });
