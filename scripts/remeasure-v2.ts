/**
 * Re-measurement v2 (directive 2026-12-21) — same workload as the 52.7%
 * measurement, but against the FULL reference text (SourceChunk, fixed
 * chunker) through top-3 passage retrieval with early stop. No analyst
 * call: decomposition is re-run once (cheap, ~3min) and SAVED so every
 * later iteration is free.
 *
 * Reports the new supported rate, the full-text/abstract-only split, and
 * exports the remaining rejections WITH their passages for user audit.
 */
import { writeFileSync, readFileSync, existsSync } from 'node:fs';

const FACTS_CACHE = 'scripts/v13-decomposed-facts.json';
const DETAILS_OUT = 'scripts/remeasure-v2-details.json';

async function main() {
  console.log('══ re-measurement v2 — full reference text + passage retrieval ══');
  const analysis = JSON.parse(readFileSync('scripts/v13-live-analyst-output.json', 'utf-8'));
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf-8'));
  const fc = frozen.frozenContext;
  const topSourceIds: string[] = fc.topSourceIds ?? [];
  const readings = fc.readings ?? [];

  const { prisma } = await import('../lib/db');
  const rows = await prisma.source.findMany({ where: { id: { in: topSourceIds } } });
  const byId = new Map(rows.map(r => [r.id, r]));
  const sources = topSourceIds.map(id => byId.get(id) ?? { id, title: '', abstract: '', qualityScore: 50, provider: id.split(':')[0] });

  // ── 1. facts — cached or re-decomposed once ──
  let allFacts: Array<{ text: string; srcRef: number }>;
  if (existsSync(FACTS_CACHE)) {
    allFacts = JSON.parse(readFileSync(FACTS_CACHE, 'utf-8'));
    console.log(`facts loaded from cache: ${allFacts.length}`);
  } else {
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
    console.log(`decomposing ${citedSentences.length} cited sentences (one-time spend, saved after)`);
    const { decomposeCitedSentences } = await import('../lib/agent/atomic-decomposition');
    const dec = await decomposeCitedSentences(citedSentences);
    allFacts = [];
    for (const s of dec.sentences) for (const f of s.facts) allFacts.push(f);
    writeFileSync(FACTS_CACHE, JSON.stringify(allFacts, null, 1));
    console.log(`decomposition: ${citedSentences.length} sentences → ${allFacts.length} facts — saved`);
  }

  // ── 2. verification through the production path — the synthetic html
  // carries the facts exactly as a published artifact would ──
  // Each fact must end as a proper sentence — the html tag-strip joins
  // adjacent paragraphs with whitespace, and a fact without terminal
  // punctuation MERGES with the next one into a run-on multi-citation
  // sentence (the defect that collapsed 459 facts into 139 extracted
  // claims in the first harness iteration). Production prose always
  // punctuates; the harness reproduces that faithfully.
  const asSentence = (t: string) => /[.!?]$/.test(t.trim()) ? t.trim() : t.trim() + '.';
  const html = allFacts.map(f => `<p>${asSentence(f.text.replace(/\[SRC-\d+\]/g, '').trim())} [SRC-${f.srcRef}]</p>`).join('\n');

  process.env.NOMOSX_MINICHECK = '1';
  const { runMinicheckVerification } = await import('../lib/agent/minicheck-verification');
  const details: any[] = [];
  const stats = await runMinicheckVerification({
    html,
    topSources: sources,
    readings,
    label: '[remeasure-v2]',
    budgetMs: 5 * 60 * 60 * 1000,
    onVerdict: (d) => { details.push(d); writeFileSync(DETAILS_OUT, JSON.stringify(details)); },
  });
  if (!stats) { console.error('verifier unavailable'); process.exit(1); }

  // ── 3. audit export — 40 remaining rejections WITH their passages ──
  const rejections = details.filter(d => d.verdict !== 'supported');
  const audit = rejections.slice(0, 40).map(d => ({
    claim: d.claim.slice(0, 300),
    srcRef: d.srcRef,
    verdict: d.verdict,
    passageOffset: d.passageOffset,
    docLength: d.docLength,
    docIsFullText: d.docIsFullText,
    passage: d.passageText.slice(0, 1000),
  }));
  writeFileSync('scripts/remeasure-v2-audit-40.json', JSON.stringify(audit, null, 1));

  const report = {
    facts: allFacts.length,
    measured: stats.checked,
    tally: { supported: stats.supported, not_supported: stats.not_supported, unclear: stats.unclear },
    supportedRate: stats.checked ? +(stats.supported / stats.checked * 100).toFixed(1) : 0,
    unsupportedRatio: stats.unsupportedRatio,
    coverageComplete: stats.coverageComplete,
    unverified: stats.unverified,
    unverifiableNoDoc: stats.unverifiableNoDoc,
    passageStats: stats.passageStats,
    durationMinutes: +(stats.durationMs / 60000).toFixed(1),
    batchesFailed: stats.batchesFailed,
    rejectedExported: audit.length,
    comparison: {
      baseline: '52.7% supported on truncated head-text, single 700-char passage',
      delta: stats.checked ? +(stats.supported / stats.checked * 100 - 52.7).toFixed(1) : 0,
      flipNote: 'the original fact set was not persisted in the first run — exact per-fact flip counting is impossible by construction; the rate delta on the same workload is the honest comparison',
    },
  };
  writeFileSync('scripts/remeasure-v2-report.json', JSON.stringify(report, null, 1));
  console.log('\n══ RE-MEASUREMENT v2 RESULT ══');
  console.log(JSON.stringify(report, null, 1));
  process.exit(0);
}

main().catch(e => { console.error('fatal:', e); process.exit(1); });
