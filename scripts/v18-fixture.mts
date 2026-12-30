/** Insert a LOCAL-ONLY fixture publication (publicId v18-render-test) into the
 *  dev database so the real /inquiry/[slug] page can be rendered and
 *  screenshotted. Scores are set to pass publicPublicationWhere purely so the
 *  page renders — they certify nothing (the simulated scores live in
 *  v18-publish.mts output). Delete with --cleanup after the test.
 *  Usage: node --import tsx scripts/v18-fixture.mts [--cleanup]
 */
import { readFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const { PrismaClient } = await import('@prisma/client');
const prisma = new PrismaClient();

const cleanup = process.argv.includes('--cleanup');
const existing = await prisma.thinkTankPublication.findFirst({ where: { publicId: 'v18-render-test' }, select: { id: true } });
if (cleanup) {
  if (existing) { await prisma.thinkTankPublication.delete({ where: { id: existing.id } }); console.log('fixture deleted:', existing.id); }
  else console.log('no fixture found');
  await prisma.$disconnect(); process.exit(0);
}

// same stored-html candidate as v18-publish.mts
const draft = readFileSync('scripts/v18-draft.html', 'utf8');
let pubHtml = draft.split('<div class="banner">')[1].split('</body>')[0]
  .replace(/<div class="banner">[\s\S]*?<\/div>/, '');
pubHtml = pubHtml.replace(/ (\[\d\])/g, (m, c) => ` <a href="#ref-${c.slice(1, -1)}">${c}</a>`);
pubHtml = pubHtml.replace(/<p class="src"><span class="srcn">\[(\d+)\]<\/span>/g,
  '<p class="src" id="ref-$1"><span class="srcn">[$1]</span>');

const vert = await prisma.vertical.findFirst({ where: { slug: 'geopolitics' }, select: { id: true } });
if (!vert) { console.error('no geopolitics vertical'); process.exit(2); }

const data = {
  verticalId: vert.id,
  type: 'DECISION_MEMO',
  title: 'Riyadh Is Building Its Security Without Israel',
  html: pubHtml,
  wordCount: 1256,
  language: 'en',
  trustScore: 73,
  qualityScore: 75,   // fixture-only: passes publicPublicationWhere bar for render test
  citationCoverage: 0.6,
  sourceIds: ['fixture-v18'],
  status: 'PUBLISHED',
  publicId: 'v18-render-test',
  publishedAt: new Date(),
  tweetedAt: new Date(), // keep the auto-tweet cron away from the fixture
};
const pub = existing
  ? await prisma.thinkTankPublication.update({ where: { id: existing.id }, data })
  : await prisma.thinkTankPublication.create({ data });
console.log('fixture publication:', pub.id, 'publicId=v18-render-test');
await prisma.$disconnect();
