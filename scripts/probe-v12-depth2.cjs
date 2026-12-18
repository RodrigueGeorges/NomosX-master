const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
(async () => {
  // v12 subjects ran 2026-12-18 — widen window and look at reader stats shape
  const runs = await prisma.pipelineRun.findMany({
    where: { createdAt: { gte: new Date('2026-12-17T00:00:00Z') } },
    select: { id: true, createdAt: true, status: true, steps: true },
    orderBy: { createdAt: 'asc' },
  });
  console.log('runs since 12-17:', runs.length);
  for (const r of runs) {
    const steps = typeof r.steps === 'string' ? JSON.parse(r.steps) : r.steps;
    const stats = steps?.stats ?? {};
    const reader = stats.reader;
    if (reader) {
      console.log(r.id.slice(0,12), r.createdAt.toISOString().slice(0,16), '| reader keys:', Object.keys(reader).slice(0,15).join(','));
      console.log('  sample:', JSON.stringify(reader).slice(0, 400));
    } else {
      console.log(r.id.slice(0,12), r.createdAt.toISOString().slice(0,16), '| no reader key | top keys:', Object.keys(stats).slice(0,12).join(','));
    }
  }
  await prisma.$disconnect();
})();
