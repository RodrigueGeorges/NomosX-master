/**
 * Post-decomposition re-verification — the REAL extract-first chain measurement.
 * The raw analyst output measures production discipline; THIS measures the
 * full chain (analyst → atomic decomposition → caps → extract-first verify).
 * Decomposition is one bounded producer LLM pass (~$0.05-0.10).
 */
import { readFileSync, writeFileSync } from 'node:fs';

async function main() {
  const analysis = JSON.parse(readFileSync('scripts/v13-ef-analyst-output.json', 'utf8'));
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
  const enriched = JSON.parse(readFileSync('scripts/v13-enriched-readings.json', 'utf8'));
  const readings: any[] = enriched.readings;
  const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];

  const { prisma } = await import('../lib/db');
  const rows = await prisma.source.findMany({ where: { id: { in: topSourceIds } } });
  const byId = new Map(rows.map(r => [r.id, r]));
  const sources = topSourceIds.map(id => byId.get(id) ?? { id, title: '', abstract: '', provider: id.split(':')[0] });

  // ── atomic decomposition (fixed: sees extract refs, preserves :Ek) ──
  const t0 = Date.now();
  const { applyAtomicDecomposition } = await import('../lib/agent/atomic-decomposition');
  const decStats = await applyAtomicDecomposition(analysis, { label: '[ef-reverify]' });
  console.log(`decomposition: ${decStats.citedSentences} cited sentences → ${decStats.atomicFacts} atomic facts, ${decStats.replaced} replacements, failed=${decStats.failed} — $${''}`, decStats);
  writeFileSync('scripts/v13-ef-decomposed.json', JSON.stringify(analysis));

  // census post-decomposition
  const cited: Array<{ text: string; extractIdx: number | null }> = [];
  const walk = (obj: any) => {
    if (typeof obj === 'string') {
      for (const s of obj.split(/(?<=[.!?])\s+/)) {
        const t = s.trim();
        if (t.length < 25) continue;
        const m = t.match(/\[SRC-(\d+)(?::E(\d+))?\]/);
        if (m) cited.push({ text: t, extractIdx: m[2] ? parseInt(m[2], 10) : null });
      }
    } else if (Array.isArray(obj)) obj.forEach(walk);
    else if (obj && typeof obj === 'object') Object.values(obj).forEach(walk);
  };
  walk(analysis);
  const withExtract = cited.filter(c => c.extractIdx !== null).length;
  console.log(`post-decomposition census: ${cited.length} cited facts, ${withExtract} with extract ref (${(withExtract / Math.max(1, cited.length) * 100).toFixed(0)}%)`);

  // ── synthesize html, apply caps, verify ──
  const renderCites = (t: string) => t.replace(/\[SRC-(\d+)(?::E(\d+))?\]/g, (_m, n, ek) =>
    `<sup class="cite"><a href="#ref-${n}" title="Source ${n}"${ek ? ` data-extract="${ek}"` : ''}>${n}</a></sup>`);
  const allText: string[] = [];
  const collect = (obj: any) => {
    if (typeof obj === 'string' && obj.length > 60) allText.push(obj);
    else if (Array.isArray(obj)) obj.forEach(collect);
    else if (obj && typeof obj === 'object') Object.values(obj).forEach(collect);
  };
  collect(analysis);
  let html = '';
  for (const para of allText) html += `<p>${renderCites(para)}</p>\n`;
  const { enforceCitedFactCap, enforceSourceShareCap } = await import('../lib/agent/cited-fact-cap');
  const shareResult = enforceSourceShareCap(html, 0.15);
  const capResult = enforceCitedFactCap(shareResult.html, 100);
  console.log(`caps: ${capResult.citedFacts} unique facts — share stripped ${shareResult.stripped}, volume stripped ${capResult.stripped}`);
  console.log('per-source:', JSON.stringify(shareResult.perSource));

  process.env.NOMOSX_MINICHECK = '1';
  const verdicts: any[] = [];
  const { runMinicheckVerification } = await import('../lib/agent/minicheck-verification');
  const vt0 = Date.now();
  const stats = await runMinicheckVerification({
    html: capResult.html, topSources: sources, readings,
    label: '[ef-reverify]',
    onVerdict: (d) => { verdicts.push(d); writeFileSync('scripts/v13-ef-reverify-verdicts.json', JSON.stringify(verdicts, null, 1)); },
  });
  const report = {
    decomposition: { ...decStats, costNote: 'bounded producer pass', minutes: +((vt0 - t0) / 60000).toFixed(1) },
    postDecompCensus: { citedFacts: cited.length, withExtractRef: withExtract },
    caps: { uniqueFacts: capResult.citedFacts, shareStripped: shareResult.stripped, volumeStripped: capResult.stripped, perSource: shareResult.perSource },
    minicheck: stats,
    verificationMinutes: +((Date.now() - vt0) / 60000).toFixed(1),
  };
  writeFileSync('scripts/v13-ef-reverify-report.json', JSON.stringify(report, null, 1));
  console.log('\n══ REVERIFY REPORT ══');
  console.log(JSON.stringify(report, null, 1));
  process.exit(0);
}
main().catch(e => { console.error('fatal:', e); process.exit(1); });
