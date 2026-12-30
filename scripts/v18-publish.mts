/** v18 publish SIMULATION — prints the ThinkTankPublication record it WOULD
 *  create. Writes NOTHING to any database.
 *  - refuses if note SHA != expected or NOMOSX_HOLD_PUBLICATION=1
 *  - trustScore / qualityScore / citationCoverage come from existing repo
 *    functions (rescoreTrustFromStats, extractPipelineScores,
 *    countDistinctCitedSources, scoreSource) applied to this note + sources
 *  - runs the simulated record through isPublicPublicationEligible /
 *    publicPublicationWhere
 *  Usage: node --import tsx scripts/v18-publish.mts [--write]
 *  (--write is NOT implemented: this script never writes.)
 */
import { readFileSync } from 'fs';
import { createHash } from 'crypto';
try { (process as any).loadEnvFile('.env.local'); } catch { }

const EXPECTED_SHA = 'dabc5378db2e9f3d94f612e5bc7a19dab33745a9fb18cf0794b0d01035a9d029';
const notePath = 'scripts/v18-note.md';
const noteBytes = readFileSync(notePath);
const sha = createHash('sha256').update(noteBytes).digest('hex');
console.log(`note SHA-256: ${sha}`);
if (sha !== EXPECTED_SHA) { console.error('REFUSE: note SHA mismatch'); process.exit(2); }
if (process.env.NOMOSX_HOLD_PUBLICATION === '1') { console.error('REFUSE: NOMOSX_HOLD_PUBLICATION=1'); process.exit(2); }

// ── stored-HTML candidate: body of scripts/v18-draft.html, citations as
//    <a href="#ref-N">[N]</a> (the format countDistinctCitedSources counts)
const draft = readFileSync('scripts/v18-draft.html', 'utf8');
const bodyHtml = draft.split('<div class="banner">')[1].split('</body>')[0]
  .replace(/<div class="banner">[\s\S]*?<\/div>/, '');
let pubHtml = bodyHtml
  .replace(/<(h1|h2|h3|p|li|td|th|strong|em|ul|ol|table|thead|tbody|tr|div|span|a)[^>]*>/g, m => m) // keep
  .replace(/<a href="(https?:[^"]+)">([^<]*)<\/a>/g, '<a href="$1">$2</a>');
// in-text citations " [n]" -> anchors (srcn spans are ">[n]<" — untouched)
pubHtml = pubHtml.replace(/ (\[\d\])/g, (m, c) => {
  const n = c.slice(1, -1);
  return ` <a href="#ref-${n}">${c}</a>`;
});
// source anchors: <span class="srcn">[n]</span> -> add id on parent <p>
pubHtml = pubHtml.replace(/<p class="src"><span class="srcn">\[(\d+)\]<\/span>/g,
  '<p class="src" id="ref-$1"><span class="srcn">[$1]</span>');

// ── sources actually cited by the note, mapped to v18-sources.json entries
//    (bibliographic mapping: note [n] -> srcRef; publishers from the note's
//    own Sources section)
const SNOTE: Record<number, { srcRef: number; publisher: string }> = {
  1: { srcRef: 20, publisher: 'Washington Institute' },
  2: { srcRef: 22, publisher: 'Saudi Press Agency' },
  3: { srcRef: 21, publisher: 'INSS' },
  4: { srcRef: 23, publisher: 'UN OCHA mirror' },
  5: { srcRef: 30, publisher: 'Middle East Institute' },
  6: { srcRef: 29, publisher: 'The Jerusalem Post' },
  7: { srcRef: 28, publisher: 'Ynet' },
  8: { srcRef: 26, publisher: 'Yeni Şafak' },
  9: { srcRef: 25, publisher: 'Reuters' },
};
const srcJson: any[] = JSON.parse(readFileSync('scripts/v18-sources.json', 'utf8'));

const { scoreSource } = await import('../lib/agent/source-quality');
const { rescoreTrustFromStats, countDistinctCitedSources } = await import('../lib/agent/pipeline-steps/trust-score');
const { extractPipelineScores, countWordsHtml } = await import('../lib/agent/inquiry-funnel-utils');
const { isPublicPublicationEligible, publicPublicationWhere, evaluatePublicationReadiness } = await import('../lib/publication-visibility');

// measure each cited source with the repo's own scorer, then attach the
// measured qualityScore/provider the trust composite consumes
const topSources: any[] = [];
for (const [nStr, meta] of Object.entries(SNOTE)) {
  const s = srcJson.find(x => x.srcRef === meta.srcRef);
  if (!s) { console.error('missing srcRef', meta.srcRef); process.exit(2); }
  const q = await scoreSource({
    id: s.srcId, title: s.title, year: s.year, type: s.type, url: s.url,
    venue: meta.publisher, provider: meta.publisher, fullText: s.text,
  }, 2026, { skipRetractionCheck: true });
  topSources.push({
    id: s.srcId, title: s.title, provider: meta.publisher,
    qualityScore: q.overall, sourceQuality: { overall: q.overall },
    year: s.year, type: s.type, url: s.url,
  });
  console.log(`source [${nStr}] ${meta.publisher}: quality ${q.overall} (${q.tier})`);
}

// canonical trust score — existing function, measured inputs where the
// pipeline would measure them; repo defaults for components this note never
// ran through the evaluator suite (disclosed in the report)
const trust = rescoreTrustFromStats({}, pubHtml, topSources);
const coverageTarget = Math.min(40, Math.max(15, Math.ceil(topSources.length * 0.35)));
const citationCoverage = Math.min(1, countDistinctCitedSources(pubHtml) / coverageTarget);

// quality score — existing extractPipelineScores on a stats bag carrying the
// measured source-quality average (no critic/structural/DA runs exist)
const avgQuality = Math.round(topSources.reduce((a, s) => a + s.qualityScore, 0) / topSources.length);
const { qualityScore, citationCoverage: epCoverage } = extractPipelineScores(
  { rank: { avgQuality } }, {}, undefined,
);

const wordCount = countWordsHtml(pubHtml);
const question = 'How does the normalization of relations between Arab states and Israel affect regional security architectures and Palestinian diplomatic positioning?';
const slug = question.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);

const record = {
  id: '(cuid — generated at insert)',
  verticalId: '(resolve: vertical.slug = "geopolitics")',
  signalId: '(resolve: radar signal matching the question)',
  type: 'DECISION_MEMO',
  title: 'Riyadh Is Building Its Security Without Israel',
  html: `<${pubHtml.length} chars>`,
  wordCount,
  language: 'en',
  trustScore: trust.score,
  qualityScore,
  citationCoverage: +citationCoverage.toFixed(4),
  claimCount: 0, factClaimCount: 0, citedClaimCount: 0,
  sourceIds: topSources.map(s => s.id),
  status: 'PUBLISHED',
  publicId: slug,
  publishedAt: new Date().toISOString(),
  tweetedAt: '(set = publishedAt → auto-tweet cron excludes it)',
  tweetId: null,
};

console.log('\n── simulated record ──');
console.log(JSON.stringify(record, null, 1));
console.log(`\ntrustScore=${trust.score} vetoes=[${trust.vetoes.join('; ') || 'none'}]`);
console.log(`qualityScore=${qualityScore} (extractPipelineScores, avgQuality=${avgQuality})`);
console.log(`citationCoverage=${citationCoverage.toFixed(4)} (${countDistinctCitedSources(pubHtml)} distinct cited / target ${coverageTarget})`);
console.log(`wordCount=${wordCount} sources=${topSources.length}`);

// eligibility — the record as it would be evaluated by the public surface
const eligibilityInput = {
  id: 'sim-v18-001', publicId: slug, title: record.title, type: record.type,
  status: 'PUBLISHED', publishedAt: new Date(),
  trustScore: trust.score, qualityScore, citationCoverage,
  wordCount, sourceIds: topSources.map(s => s.id),
};
console.log('\nisPublicPublicationEligible:', isPublicPublicationEligible(eligibilityInput));
console.log('evaluatePublicationReadiness:', JSON.stringify(evaluatePublicationReadiness(eligibilityInput), null, 1));
console.log('\npublicPublicationWhere(record) would match:', JSON.stringify(publicPublicationWhere({ id: 'sim-v18-001' }), null, 0).slice(0, 400));

// DB resolution check (read-only): does the radar signal exist in THIS db?
const { PrismaClient } = await import('@prisma/client');
const prisma = new PrismaClient();
const sig = await prisma.signal.findFirst({
  where: { title: { contains: 'normalization of relations between Arab states and Israel' } },
  select: { id: true, title: true, status: true },
});
console.log('\nsignalId resolution:', sig ? `${sig.id} (${sig.status}) — "${sig.title.slice(0, 70)}"` : 'NONE — no matching radar signal in this database');
const vert = await prisma.vertical.findFirst({ where: { slug: 'geopolitics' }, select: { id: true, name: true } });
console.log('verticalId resolution:', vert ? `${vert.id} (${vert.name})` : 'NONE');
await prisma.$disconnect();
process.exit(0);
