const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
(async () => {
  // v12 ran 2026-12-18 — find its pipeline runs
  const runs = await prisma.pipelineRun.findMany({
    where: { createdAt: { gte: new Date('2026-12-18T00:00:00Z') } },
    select: { id: true, createdAt: true, status: true, steps: true },
    orderBy: { createdAt: 'asc' },
  });
  console.log('pipeline runs since 2026-12-18:', runs.length);
  for (const r of runs) {
    const steps = typeof r.steps === 'string' ? JSON.parse(r.steps) : r.steps;
    const stats = steps?.stats ?? steps ?? {};
    const reader = stats.reader ?? stats.readings ?? {};
    // try several shapes
    const depths = stats.readingDepths ?? reader.depths ?? null;
    console.log(r.id.slice(0, 12), r.createdAt.toISOString().slice(0, 16), r.status,
      '| keys:', Object.keys(stats).filter(k => /read|depth|corpus/i.test(k)).join(','));
  }
  await prisma.$disconnect();
})();
