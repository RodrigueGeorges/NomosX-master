import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();
const types = await prisma.thinkTankQualityCheck.groupBy({ by: ['checkType'], _count: true });
console.log('check types:', types.map(t => `${t.checkType}:${t._count}`).join(' '));
const cit = await prisma.thinkTankQualityCheck.findFirst({ where: { checkType: 'CITATION' }, orderBy: { createdAt: 'desc' } });
if (cit) console.log('sample CITATION detail keys:', Object.keys(cit.details ?? {}).join(','), '| len:', JSON.stringify(cit.details ?? {}).length);
await prisma.$disconnect();
