/* eslint-disable no-console */
/**
 * Export recent think-tank pipeline runs (steps + stats) to JSON for offline
 * analysis. Usage: DATABASE_URL=... node node_modules/tsx/dist/cli.mjs scripts/export-prod-runs.ts [n]
 */
import fs from 'node:fs';
import path from 'node:path';

async function main() {
  const n = Number(process.argv[2] ?? 15);
  const { default: prisma } = await import('../lib/db');
  const runs = await prisma.pipelineRun.findMany({
    orderBy: { startedAt: 'desc' },
    take: n,
    select: {
      id: true, question: true, format: true, status: true,
      steps: true, totalCostUsd: true, totalTokensIn: true, totalTokensOut: true,
      durationMs: true, sourcesFound: true, sourcesRanked: true, sourcesUsed: true,
      trustScore: true, qualityScore: true, error: true,
      startedAt: true, finishedAt: true,
    },
  });
  const briefs = await prisma.brief.findMany({
    orderBy: { createdAt: 'desc' },
    take: n,
    select: {
      id: true, kind: true, question: true, trustScore: true, qualityScore: true,
      metadata: true, lineage: true, pipelineRunId: true, publishedAt: true, createdAt: true,
    },
  });
  const publications = await prisma.thinkTankPublication.findMany({
    orderBy: { createdAt: 'desc' },
    take: n,
    select: {
      id: true, title: true, status: true, trustScore: true, qualityScore: true,
      wordCount: true, publishedAt: true, createdAt: true,
    },
  });
  const out = path.join('logs', 'prod-runs', `runs-${new Date().toISOString().slice(0, 10)}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ exportedAt: new Date().toISOString(), runs, briefs, publications }, null, 2));
  console.log(`wrote ${out} (${runs.length} runs, ${briefs.length} briefs, ${publications.length} publications)`);
  await prisma.$disconnect();
}

main().catch(e => { console.error(e); process.exit(1); });
