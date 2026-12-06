/**
 * Which providers feed our notes? Run before renewing any paid provider.
 *   npx tsx --env-file=.env.local scripts/index/provider-value.ts [--days 90]
 */
import { computeProviderValue } from '../../lib/agent/provider-value';

async function main() {
  const i = process.argv.indexOf('--days');
  const days = i >= 0 ? Number(process.argv[i + 1]) : 90;
  const { prisma } = await import('../../lib/db');
  const notes = await prisma.thinkTankPublication.findMany({
    where: { createdAt: { gte: new Date(Date.now() - days * 864e5) } },
    select: { status: true, sourceIds: true },
  });
  const ids = [...new Set(notes.flatMap(n => n.sourceIds))];
  const rows = await prisma.source.findMany({ where: { id: { in: ids } }, select: { id: true, provider: true } });
  const table = computeProviderValue(notes, new Map(rows.map(r => [r.id, r.provider])));
  console.table(table.map(r => ({ ...r, share: `${(r.share * 100).toFixed(1)}%` })));
  await prisma.$disconnect();
}
main().catch(e => { console.error(e); process.exit(1); });
