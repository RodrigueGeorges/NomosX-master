/**
 * Atomic-decomposition measurement (directive 2026-12-21 decision tree):
 * the v13 live-analyst replay measured 32.5% MiniCheck-supported — below the
 * 90% bar — so this harness applies the decomposition pass to the SAME saved
 * analyst output, then re-measures MiniCheck support on the atomic facts.
 * Reports the new rate, the fact count inflation, and per-pair duration.
 */
import { writeFileSync, readFileSync } from 'node:fs';

async function main() {
  console.log('══ atomic-decomposition → MiniCheck re-measurement ══');
  const analysis = JSON.parse(readFileSync('scripts/v13-live-analyst-output.json', 'utf-8'));
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf-8'));
  const fc = frozen.frozenContext;
  const topSourceIds: string[] = fc.topSourceIds ?? [];
  const readings = fc.readings ?? [];

  const { prisma } = await import('../lib/db');
  const rows = await prisma.source.findMany({ where: { id: { in: topSourceIds } } });
  const byId = new Map(rows.map(r => [r.id, r]));
  const sources = topSourceIds.map(id => byId.get(id) ?? { id, title: '', abstract: '', qualityScore: 50, provider: id.split(':')[0] });

  // 1. extract cited sentences — same walk as the first measurement
  const citedSentences: string[] = [];
  const walk = (obj: any) => {
    if (typeof obj === 'string') {
      for (const s of obj.split(/(?<=[.!?])\s+/)) {
        const t = s.trim();
        if (t.length >= 25 && /\[SRC-\d+\]/.test(t)) citedSentences.push(t);
      }
    } else if (Array.isArray(obj)) obj.forEach(walk);
    else if (obj && typeof obj === 'object') Object.values(obj).forEach(walk);
  };
  walk(analysis);
  console.log(`census: ${citedSentences.length} cited sentences to decompose`);

  // 2. decomposition pass — live producer spend (small), then measurement
  const { decomposeCitedSentences } = await import('../lib/agent/atomic-decomposition');
  const t0 = Date.now();
  const dec = await decomposeCitedSentences(citedSentences);
  const decMin = ((Date.now() - t0) / 60000).toFixed(1);
  const allFacts: Array<{ text: string; srcRef: number }> = [];
  for (const s of dec.sentences) for (const f of s.facts) allFacts.push(f);
  console.log(`decomposition: ${citedSentences.length} sentences → ${allFacts.length} atomic facts in ${decMin}min`);

  // 3. rebuild pairs against the same frozen documents
  process.env.NOMOSX_MINICHECK = '1';
  const { minicheckCheck } = await import('../lib/quant/minicheck-client');
  const { bestPassage } = await import('../lib/agent/devils-advocate');
  const pairs: Array<{ claim: string; document: string }> = [];
  let skipped = 0;
  for (const f of allFacts) {
    const src = sources[f.srcRef - 1] as any;
    if (!src) { skipped++; continue; }
    const reading = (readings as any[]).find(r => r.sourceId === src.id);
    const doc = String(reading?.extractedText ?? src.fullText ?? src.abstract ?? '');
    if (doc.length < 200) { skipped++; continue; }
    const claim = f.text.replace(/\[SRC-\d+\]/g, '').trim();
    if (claim.length >= 20) pairs.push({ claim: claim.slice(0, 1000), document: bestPassage(doc, claim, 700) });
    else skipped++;
  }
  console.log(`pairs: ${pairs.length} (${skipped} skipped — no doc/short)`);

  // 4. MiniCheck measurement — batches of 4, same as production
  const MC_BATCH = 4;
  const allResults: Array<{ label: string; score: number }> = [];
  let durationMs = 0;
  let failed = 0;
  for (let i = 0; i < pairs.length; i += MC_BATCH) {
    const mc = await minicheckCheck(pairs.slice(i, i + MC_BATCH));
    if (mc) { allResults.push(...mc.results); durationMs += mc.durationMs; }
    else failed++;
    process.stdout.write(`   batch ${Math.floor(i / MC_BATCH) + 1}/${Math.ceil(pairs.length / MC_BATCH)} (${allResults.length} measured)\n`);
  }

  const tally: Record<string, number> = { supported: 0, not_supported: 0, unclear: 0 };
  for (const v of allResults) tally[v.label] = (tally[v.label] ?? 0) + 1;
  const measured = allResults.length;
  const report = {
    citedSentences: citedSentences.length,
    atomicFacts: allFacts.length,
    inflationRatio: +(allFacts.length / citedSentences.length).toFixed(2),
    decompositionMinutes: +decMin,
    pairsBuilt: pairs.length, measured, batchesFailed: failed,
    tally,
    supportedRate: measured ? +(tally.supported / measured * 100).toFixed(1) : 0,
    perPairSeconds: measured ? +(durationMs / measured / 1000).toFixed(1) : 0,
    totalMinicheckMinutes: +(durationMs / 60000).toFixed(1),
    sampleFacts: allFacts.slice(0, 6).map(f => f.text.slice(0, 200)),
    comparisonBaseline: { supportedRate: 32.5, citedCount: 249 },
  };
  writeFileSync('scripts/v13-decomposed-report.json', JSON.stringify(report, null, 1));
  console.log('\n══ DEcomposed MEASUREMENT ══');
  console.log(JSON.stringify({ ...report, sampleFacts: undefined }, null, 1));
  process.exit(0);
}

main().catch(e => { console.error('fatal:', e); process.exit(1); });
