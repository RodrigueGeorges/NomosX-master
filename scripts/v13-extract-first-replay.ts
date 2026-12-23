/**
 * POINT-6 PARTIAL-CUT REPLAY (directive 2026-12-23): v13 corpus, extract-first
 * architecture end-to-end measurement.
 *
 *  - corpus: frozen v13 top sources (same order)
 *  - readings: RE-EXTRACTED with the evidence-carrying reader (v13-enriched-readings.json)
 *    — venue-filtered (podcast/student/foundational = context-only, citable:false)
 *  - analyst: LIVE with the extract-first contract (verbatim numbered extracts)
 *  - post-render: fact cap 100 + source share cap 15%
 *  - verification: extract-first MiniCheck (extract ≤500 chars + context sentence)
 *
 * Reports: facts cited, extract references valid/invalid, MiniCheck supported
 * rate (full denominator), duration, cost. REAL SPEND (glm analyst passes).
 */
import { readFileSync, writeFileSync } from 'node:fs';

async function main() {
  console.log('══ POINT-6 REPLAY: v13 extract-first (reader+analyst+venue+caps) ══\n');
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf-8'));
  const enriched = JSON.parse(readFileSync('scripts/v13-enriched-readings.json', 'utf-8'));
  const question: string = frozen.question;
  const fc = frozen.frozenContext;
  const topSourceIds: string[] = fc.topSourceIds ?? [];
  const readings: any[] = enriched.readings;
  console.log(`question: ${question.slice(0, 90)}`);
  console.log(`corpus: ${topSourceIds.length} top sources, ${readings.length} enriched readings (${readings.filter(r => r.citable).length} citable)`);

  const { prisma } = await import('../lib/db');
  const rows = await prisma.source.findMany({ where: { id: { in: topSourceIds } } });
  const byId = new Map(rows.map(r => [r.id, r]));
  const sources = topSourceIds.map(id => byId.get(id) ?? {
    id,
    title: id.replace(/^(bing-news|crossref|datacite|doaj|exa|openaire|zenodo|foundational):/, '').replace(/[-_]\d+/g, ' ').slice(0, 120),
    abstract: '', qualityScore: 50, provider: id.split(':')[0], citationCount: 0, year: null, createdAt: new Date(),
  });

  // ── LIVE ANALYST — extract-first contract active in the corpus rendering ──
  const { analystAgentV3 } = await import('../lib/agent/analyst-multipass');
  const t0 = Date.now();
  console.log('\n── live analyst (extract-first) — real glm spend ──');
  const analysis = await analystAgentV3(question, sources as any[], readings as any[], {
    depth: 'strategic',
    preDraftReview: false,
  });
  const analystMin = (Date.now() - t0) / 60000;
  const analystCost = (analysis as any)?.costUsd ?? (analysis as any)?.cost ?? null;
  console.log(`analyst complete in ${analystMin.toFixed(1)}min — cost $${analystCost}`);
  writeFileSync('scripts/v13-ef-analyst-output.json', JSON.stringify(analysis));

  // ── census: cited facts with extract refs ──
  const cited: Array<{ text: string; srcRef: number; extractIdx: number | null }> = [];
  const walk = (obj: any) => {
    if (typeof obj === 'string') {
      for (const s of obj.split(/(?<=[.!?])\s+/)) {
        const t = s.trim();
        if (t.length < 25) continue;
        const m = t.match(/\[SRC-(\d+)(?::E(\d+))?\]/);
        if (m) cited.push({ text: t, srcRef: parseInt(m[1], 10), extractIdx: m[2] ? parseInt(m[2], 10) : null });
      }
    } else if (Array.isArray(obj)) obj.forEach(walk);
    else if (obj && typeof obj === 'object') Object.values(obj).forEach(walk);
  };
  walk(analysis);
  const withExtract = cited.filter(c => c.extractIdx !== null).length;
  console.log(`\n── census: ${cited.length} cited facts, ${withExtract} carrying [SRC-N:Ek] (${(withExtract / Math.max(1, cited.length) * 100).toFixed(0)}%) ──`);

  // ── extract-reference validity: does each resolve against the reading? ──
  const { numberedExtracts } = await import('../lib/agent/evidence-extracts');
  const readingBySourceId = new Map(readings.map((r: any) => [r.sourceId, r]));
  let validRefs = 0, invalidRefs = 0, missingRefs = 0;
  for (const c of cited) {
    if (c.extractIdx === null) { missingRefs++; continue; }
    const src: any = sources[c.srcRef - 1];
    const reading: any = src ? readingBySourceId.get(src.id) : null;
    const extracts = numberedExtracts(reading);
    if (c.extractIdx >= 1 && c.extractIdx <= extracts.length) validRefs++;
    else invalidRefs++;
  }
  console.log(`extract refs: ${validRefs} valid / ${invalidRefs} invalid / ${missingRefs} missing (bare [SRC-N])`);

  // ── fact caps: max 100 unique, max 15% per source ──
  // build a synthetic html the way the renderer would emit it — one <p> per
  // analysis paragraph, citations rendered to sup tags with data-extract
  const htmlBody = (analysis as any)?.narrative ?? (analysis as any)?.synthesis ?? '';
  let html = '';
  const renderCites = (t: string) => t.replace(/\[SRC-(\d+)(?::E(\d+))?\]/g, (_m, n, ek) =>
    `<sup class="cite"><a href="#ref-${n}" title="Source ${n}"${ek ? ` data-extract="${ek}"` : ''}>${n}</a></sup>`);
  const allText: string[] = [];
  const collect = (obj: any) => {
    if (typeof obj === 'string' && obj.length > 60) allText.push(obj);
    else if (Array.isArray(obj)) obj.forEach(collect);
    else if (obj && typeof obj === 'object') Object.values(obj).forEach(collect);
  };
  collect(analysis);
  for (const para of allText) html += `<p>${renderCites(para)}</p>\n`;

  const { enforceCitedFactCap, enforceSourceShareCap } = await import('../lib/agent/cited-fact-cap');
  const shareResult = enforceSourceShareCap(html, 0.15);
  const capResult = enforceCitedFactCap(shareResult.html, 100);
  console.log(`caps: ${capResult.citedFacts} unique cited facts — share-cap stripped ${shareResult.stripped}, volume-cap stripped ${capResult.stripped}`);
  console.log('per-source distribution:', JSON.stringify(shareResult.perSource));

  // ── extract-first MiniCheck verification (production path) ──
  process.env.NOMOSX_MINICHECK = '1';
  const vt0 = Date.now();
  const verdicts: any[] = [];
  const { runMinicheckVerification } = await import('../lib/agent/minicheck-verification');
  const stats = await runMinicheckVerification({
    html: capResult.html,
    topSources: sources,
    readings,
    label: '[ef-replay]',
    onVerdict: (d) => { verdicts.push(d); writeFileSync('scripts/v13-ef-verdicts.json', JSON.stringify(verdicts, null, 1)); },
  });

  const report = {
    question: question.slice(0, 120),
    analystMinutes: +analystMin.toFixed(1),
    analystCostUsd: analystCost,
    citedFacts: cited.length,
    factsWithExtractRef: withExtract,
    extractRefs: { valid: validRefs, invalid: invalidRefs, missing: missingRefs },
    caps: { uniqueFacts: capResult.citedFacts, shareStripped: shareResult.stripped, volumeStripped: capResult.stripped, perSource: shareResult.perSource },
    minicheck: stats,
    verificationMinutes: +((Date.now() - vt0) / 60000).toFixed(1),
  };
  writeFileSync('scripts/v13-ef-report.json', JSON.stringify(report, null, 1));
  console.log('\n══ REPORT ══');
  console.log(JSON.stringify(report, null, 1));
  process.exit(0);
}
main().catch(e => { console.error('fatal:', e); process.exit(1); });
