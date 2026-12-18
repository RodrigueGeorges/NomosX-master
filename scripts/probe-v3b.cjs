const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
(async () => {
  const types = await prisma.thinkTankQualityCheck.groupBy({ by: ['checkType'], _count: { _all: true } });
  console.log('types:', types.map(t => t.checkType + ':' + t._count._all).join(' '));
  const cit = await prisma.thinkTankQualityCheck.findFirst({ where: { checkType: 'CITATION' } });
  if (cit) console.log('CITATION sample:', JSON.stringify(cit.details).slice(0, 300));
  else console.log('no CITATION checks found');
  await prisma.$disconnect();
})().catch(e => { console.log('ERR:', e.message.slice(0, 200)); process.exit(1); });
