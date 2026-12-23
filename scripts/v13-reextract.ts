/**
 * Re-extraction of the v13 frozen corpus with the evidence-carrying reader
 * (directive 2026-12-23, point 6 prerequisite). The frozen readings predate
 * the extract-first reader: claims carry no verified evidence, and 41% had
 * no support in their text at all. This pass re-runs deepExtract on the
 * REASSEMBLED FULL TEXTS (SourceChunk) for every citable source, and writes
 * v13-enriched-readings.json — the input the replay freezes instead.
 *
 * Cost: one bounded LLM call per citable source (~15 × $0.005-0.01).
 */
import { writeFileSync } from 'node:fs';

async function main() {
  const frozen = JSON.parse(require('fs').readFileSync('scripts/v13-frozen-context.json', 'utf8'));
  const fc = frozen.frozenContext;
  const topSourceIds: string[] = fc.topSourceIds ?? [];
  const oldReadings: any[] = fc.readings ?? [];

  const { prisma } = await import('../lib/db');
  const { deepExtract } = await import('../lib/agent/reader-agent-v3');
  const { fullTextFromChunks } = await import('../lib/agent/minicheck-verification');

  const rows = await prisma.source.findMany({ where: { id: { in: topSourceIds } } });
  const byId = new Map(rows.map((r: any) => [r.id, r]));
  const enriched: any[] = [];
  let totalCost = 0;
  const venueFlags: any[] = [];

  for (const id of topSourceIds) {
    const src: any = byId.get(id) ?? { id, title: '', abstract: '', provider: id.split(':')[0] };
    const old = oldReadings.find((r: any) => r.sourceId === id);
    const chunked = await fullTextFromChunks(id).catch(() => null);
    const text = (chunked && chunked.length > 200) ? chunked : String(old?.extractedText ?? src.abstract ?? '');

    // replicate the reader's context-only guard deterministically — no LLM
    // spend on notices/podcasts/student work (they are context, not evidence)
    const head = text.slice(0, 3000).toLowerCase();
    const titleL = String(src.title ?? '').toLowerCase();
    const isFoundational = id.startsWith('foundational:') || src.provider === 'foundational';
    const isPodcast = /^ep[.\s]\d/.test(titleL) || head.includes('episode summary') || head.includes('show notes');
    const isStudent = head.includes('undergraduate honors thesis') || head.includes("master's thesis") || head.includes('bachelor thesis') || head.includes('thesis submitted');
    const thin = text.length < 200;
    if (isFoundational || isPodcast || isStudent || thin) {
      venueFlags.push({ id: id.slice(0, 45), flag: isFoundational ? 'foundational' : isPodcast ? 'podcast' : isStudent ? 'student-memoir' : 'thin', citable: false });
      enriched.push({
        ...(old ?? {}), sourceId: id, claims: [], results: [], claimEvidence: [], resultEvidence: [],
        citable: false, extractionSkipped: isFoundational ? 'foundational_context_only' : isPodcast || isStudent ? 'venue_context_only' : 'insufficient_text',
        extractedText: text.slice(0, 8000),
      });
      console.log(`${id.slice(0, 45)} — context-only, no extraction`);
      continue;
    }

    const depth = text.length > 8500 ? 'full_text' : 'abstract';
    const reading = await deepExtract(src, text, depth as any, undefined, depth === 'full_text' ? 'pdf-parse' : 'abstract');
    totalCost += (reading as any).costUsd ?? 0;
    enriched.push({ ...reading, citable: true });
    console.log(`${id.slice(0, 45)} — ${(reading.claims ?? []).length} claims + ${(reading.results ?? []).length} results verified-evidence ($${((reading as any).costUsd ?? 0).toFixed(4)})`);
  }

  writeFileSync('scripts/v13-enriched-readings.json', JSON.stringify({ readings: enriched, venueFlags, totalCostUsd: totalCost }, null, 1));
  console.log(`\nenriched readings written — cost $${totalCost.toFixed(3)}`);
  console.log('venue flags:', JSON.stringify(venueFlags, null, 1));
  process.exit(0);
}
main().catch(e => { console.error('fatal:', e); process.exit(1); });
