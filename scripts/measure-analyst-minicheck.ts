/**
 * MiniCheck measurement on the saved live-analyst output (atomic-fact contract).
 * Standalone phase — no LLM spend, reads scripts/v13-live-analyst-output.json.
 */
import { writeFileSync, readFileSync } from 'node:fs';

async function main() {
  console.log('══ MiniCheck measurement on live-analyst output ══');
  const analysis = JSON.parse(readFileSync('scripts/v13-live-analyst-output.json', 'utf-8'));
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf-8'));
  const fc = frozen.frozenContext;
  const topSourceIds: string[] = fc.topSourceIds ?? [];
  const readings = fc.readings ?? [];

  const { prisma } = await import('../lib/db');
  const rows = await prisma.source.findMany({ where: { id: { in: topSourceIds } } });
  const byId = new Map(rows.map(r => [r.id, r]));
  const sources = topSourceIds.map(id => byId.get(id) ?? { id, title: '', abstract: '', qualityScore: 50, provider: id.split(':')[0] });

  const citedSentences: Array<{ text: string; srcRef: number }> = [];
  const analysisSentences: string[] = [];
  const walk = (obj: any) => {
    if (typeof obj === 'string') {
      for (const s of obj.split(/(?<=[.!?])\s+/)) {
        const t = s.trim();
        if (t.length < 25) continue;
        const citeMatch = t.match(/\[SRC-(\d+)\]/);
        if (citeMatch) citedSentences.push({ text: t.replace(/\[SRC-\d+\]/g, '').trim(), srcRef: parseInt(citeMatch[1], 10) });
        else analysisSentences.push(t);
      }
    } else if (Array.isArray(obj)) obj.forEach(walk);
    else if (obj && typeof obj === 'object') Object.values(obj).forEach(walk);
  };
  walk(analysis);
  console.log(`census: ${citedSentences.length} cited / ${analysisSentences.length} analysis`);

  process.env.NOMOSX_MINICHECK = '1';
  const { minicheckCheck } = await import('../lib/quant/minicheck-client');
  const { bestPassage } = await import('../lib/agent/devils-advocate');

  const pairs: Array<{ claim: string; document: string }> = [];
  let skipped = 0;
  for (const c of citedSentences) {
    const src = sources[c.srcRef - 1] as any;
    if (!src) { skipped++; continue; }
    const reading = (readings as any[]).find(r => r.sourceId === src.id);
    const doc = String(reading?.extractedText ?? src.fullText ?? src.abstract ?? '');
    if (doc.length < 200) { skipped++; continue; }
    pairs.push({ claim: c.text.slice(0, 1000), document: bestPassage(doc, c.text, 700) });
  }
  console.log(`pairs: ${pairs.length} (${skipped} skipped — no doc)`);

  const MC_BATCH = 4;
  const allResults: Array<{ label: string; score: number }> = [];
  let durationMs = 0;
  const batchTimes: number[] = [];
  for (let i = 0; i < pairs.length; i += MC_BATCH) {
    const bt0 = Date.now();
    const mc = await minicheckCheck(pairs.slice(i, i + MC_BATCH));
    batchTimes.push((Date.now() - bt0) / 1000);
    if (mc) { allResults.push(...mc.results); durationMs += mc.durationMs; }
    process.stdout.write(`   batch ${Math.floor(i / MC_BATCH) + 1}/${Math.ceil(pairs.length / MC_BATCH)}: ${batchTimes[batchTimes.length - 1].toFixed(1)}s (${allResults.length} measured)\n`);
  }

  const tally: Record<string, number> = { supported: 0, not_supported: 0, unclear: 0 };
  for (const v of allResults) tally[v.label] = (tally[v.label] ?? 0) + 1;
  const measured = allResults.length;
  const report = {
    citedCount: citedSentences.length, analysisCount: analysisSentences.length,
    pairsBuilt: pairs.length, measured, tally,
    supportedRate: measured ? +(tally.supported / measured * 100).toFixed(1) : 0,
    perPairSeconds: measured ? +(durationMs / measured / 1000).toFixed(1) : 0,
    totalMinicheckMinutes: +(durationMs / 60000).toFixed(1),
    batchTimes,
    sampleCited: citedSentences.slice(0, 5).map(c => c.text.slice(0, 200)),
    sampleAnalysis: analysisSentences.slice(0, 5).map(s => s.slice(0, 200)),
  };
  writeFileSync('scripts/v13-live-analyst-report.json', JSON.stringify(report, null, 1));
  console.log('\n══ MEASUREMENT ══');
  console.log(JSON.stringify({ ...report, batchTimes: undefined, sampleCited: undefined, sampleAnalysis: undefined }, null, 1));
  process.exit(0);
}
main().catch(e => { console.error('fatal:', (e as Error)?.message?.slice(0, 300)); process.exit(1); });
