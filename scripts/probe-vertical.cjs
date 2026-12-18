const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
(async () => {
  const vs = await prisma.vertical.findMany({ where: { isActive: true }, select: { id: true, slug: true, name: true } }).catch(() => []);
  console.log('active verticals:', JSON.stringify(vs));
  await prisma.$disconnect();
})();
