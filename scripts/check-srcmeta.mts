import { readFileSync } from 'fs';
const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];
const { prisma } = await import('../lib/db');
for (let i = 0; i < topSourceIds.length; i++) {
  const s: any = await prisma.source.findUnique({ where: { id: topSourceIds[i] } }).catch(() => null);
  console.log(`SRC-${i + 1}:`, s ? `${String(s.title ?? '').slice(0, 60)} | year=${s.year ?? '?'} | authors=${(s.authors ? JSON.stringify(s.authors).slice(0, 60) : '?')} | venue=${String(s.venue ?? '').slice(0, 40)}` : 'NOT IN DB');
}
await prisma.$disconnect();
