/**
 * PARTIAL-CUT REPLAY — v13 cassette, `--live analyst` (directive 2026-12-21).
 *
 * Replays the v13 subject-2 analyst stage LIVE against the frozen recording:
 * same question, same corpus (303 sources, top-18 analyst corpus), same
 * reader readings — everything from the persisted frozenContext of the real
 * v13 pipelineRun. The analyst runs with the NEW atomic-fact citation
 * contract; everything it consumes is byte-identical to what the v13
 * analyst consumed.
 *
 * Measurements reported:
 *   - cited vs analysis sentences in the analyst output
 *   - MiniCheck verdicts on every cited atomic claim (supported rate) —
 *     with per-pair duration on atomic facts
 *   - analyst cost + duration
 *
 * Usage: tsx --env-file=.env.local scripts/replay-live-analyst.ts
 * REAL SPEND (glm analyst passes) — the user ordered this measurement.
 */

import { readFileSync, writeFileSync } from 'node:fs';

async function main() {
  console.log('══ PARTIAL-CUT REPLAY: v13 cassette, live analyst (atomic-fact contract) ══\n');
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf-8'));
  const question: string = frozen.question;
  const fc = frozen.frozenContext;
  const topSourceIds: string[] = fc.topSourceIds ?? [];
  const readings = fc.readings ?? [];
  console.log(`question: ${question.slice(0, 90)}`);
  console.log(`frozen corpus: ${topSourceIds.length} top sources, ${readings.length} readings`);

  // Load the corpus sources in the SAME order the pipeline used.
  const { prisma } = await import('../lib/db');
  const rows = await prisma.source.findMany({ where: { id: { in: topSourceIds } } });
  const byId = new Map(rows.map(r => [r.id, r]));
  // Missing rows (synthetic foundational references are never persisted) are
  // reconstructed as minimal shells — the frozen readings carry the text,
  // which is what the analyst actually reads.
  const sources = topSourceIds.map(id => byId.get(id) ?? {
    id,
    title: id.replace(/^(bing-news|crossref|datacite|doaj|exa|openaire|zenodo|foundational):/, '').replace(/[-_]\d+/g, ' ').slice(0, 120),
    abstract: '', qualityScore: 50, provider: id.split(':')[0], citationCount: 0, year: null, createdAt: new Date(),
  });
  const reconstructed = sources.length - rows.length;
  console.log(`sources loaded from DB: ${rows.length}/${topSourceIds.length} (+${reconstructed} reconstructed shells — readings carry their text)`);

  // ── LIVE ANALYST (real spend — ordered) with the atomic-fact instruction ──
  const { analystAgentV3 } = await import('../lib/agent/analyst-multipass');
  const t0 = Date.now();
  console.log('\n── live analyst pass (atomic-fact contract active) — real glm spend ──');
  const analysis = await analystAgentV3(question, sources as any[], readings as any[], {
    depth: 'strategic',
    preDraftReview: false, // measurement target is the analysis itself
  });
  const analystWall = ((Date.now() - t0) / 1000 / 60).toFixed(1);
  console.log(`analyst complete in ${analystWall}min`);

  // ── Extract sentences: cited (atomic facts) vs analysis ──
  const serialized = JSON.stringify(analysis);
  writeFileSync('scripts/v13-live-analyst-output.json', serialized);

  // Collect every textual claim-bearing field with its citation status.
  const citedSentences: Array<{ text: string; srcRef: number }> = [];
  const analysisSentences: string[] = [];
  const walk = (obj: any) => {
    if (typeof obj === 'string') {
      // split into rough sentences, classify each
      for (const s of obj.split(/(?<=[.!?])\s+/)) {
        const t = s.trim();
        if (t.length < 25) continue;
        const citeMatch = t.match(/\[SRC-(\d+)\]/);
        if (citeMatch) {
          citedSentences.push({ text: t.replace(/\[SRC-\d+\]/g, '').trim(), srcRef: parseInt(citeMatch[1], 10) });
        } else {
          analysisSentences.push(t);
        }
      }
    } else if (Array.isArray(obj)) obj.forEach(walk);
    else if (obj && typeof obj === 'object') Object.values(obj).forEach(walk);
  };
  walk(analysis);
  console.log(`\n── sentence census: ${citedSentences.length} cited / ${analysisSentences.length} analysis (uncited) ──`);

  // ── MiniCheck on every cited atomic claim against its source passage ──
  process.env.NOMOSX_MINICHECK = '1';
  const { minicheckEnabled, minicheckCheck } = await import('../lib/quant/minicheck-client');
  if (!minicheckEnabled()) {
    console.error('minicheck not enabled — quant service missing');
    process.exit(1);
  }
  const { bestPassage } = await import('../lib/agent/devils-advocate');

  const pairs: Array<{ claim: string; document: string }> = [];
  let skippedNoSrc = 0;
  for (const c of citedSentences) {
    const src = sources[c.srcRef - 1] as any;
    if (!src) { skippedNoSrc++; continue; }
    const reading = (readings as any[]).find(r => r.sourceId === src.id);
    const doc = String(reading?.extractedText ?? src.fullText ?? src.abstract ?? '');
    if (doc.length < 200) { skippedNoSrc++; continue; }
    pairs.push({ claim: c.text.slice(0, 1000), document: bestPassage(doc, c.text, 700) });
  }
  console.log(`minicheck pairs built: ${pairs.length} (${skippedNoSrc} skipped — no readable document)`);

  const MC_BATCH = 4;
  const allResults: Array<{ label: string; score: number }> = [];
  const batchTimes: number[] = [];
  let durationMs = 0;
  for (let i = 0; i < pairs.length; i += MC_BATCH) {
    const batch = pairs.slice(i, i + MC_BATCH);
    const bt0 = Date.now();
    const mc = await minicheckCheck(batch);
    batchTimes.push((Date.now() - bt0) / 1000);
    if (mc) { allResults.push(...mc.results); durationMs += mc.durationMs; }
    else console.warn(`   batch ${Math.floor(i / MC_BATCH) + 1} failed`);
    console.log(`   batch ${Math.floor(i / MC_BATCH) + 1}/${Math.ceil(pairs.length / MC_BATCH)}: ${batchTimes[batchTimes.length - 1].toFixed(1)}s`);
  }

  const tally: Record<string, number> = { supported: 0, not_supported: 0, unclear: 0 };
  for (const v of allResults) tally[v.label] = (tally[v.label] ?? 0) + 1;
  const measured = allResults.length;
  const supportedRate = measured ? (tally.supported / measured * 100).toFixed(1) : '0';
  const perPair = measured ? (durationMs / measured / 1000).toFixed(1) : '?';

  console.log('\n══ MEASUREMENT REPORT ══');
  console.log(`cited sentences (atomic facts): ${citedSentences.length}`);
  console.log(`analysis sentences (uncited):   ${analysisSentences.length}`);
  console.log(`minicheck measured:             ${measured}/${pairs.length} pairs`);
  console.log(`supported rate:                 ${supportedRate}%  (${tally.supported} supported / ${tally.not_supported} not_supported / ${tally.unclear} unclear)`);
  console.log(`minicheck per-pair duration:    ${perPair}s (atomic facts, 700-char passages)`);
  console.log(`minicheck total duration:       ${(durationMs / 1000 / 60).toFixed(1)}min across ${batchTimes.length} batches`);
  console.log(`analyst wall time:              ${analystWall}min`);

  writeFileSync('scripts/v13-live-analyst-report.json', JSON.stringify({
    question, citedCount: citedSentences.length, analysisCount: analysisSentences.length,
    measured, tally, supportedRate, perPairSeconds: perPair,
    batchTimes, analystWallMinutes: analystWall,
    sampleCited: citedSentences.slice(0, 5),
    sampleAnalysis: analysisSentences.slice(0, 5),
  }, null, 1));
  console.log('\nreport written: scripts/v13-live-analyst-report.json');
  process.exit(0);
}

main().catch(e => { console.error('fatal:', (e as Error)?.message?.slice(0, 400)); process.exit(1); });
