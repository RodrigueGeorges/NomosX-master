const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
(async () => {
  const total = await prisma.sourceChunk.count();
  console.log('total SourceChunks in db:', total);
  const data = JSON.parse(require('fs').readFileSync('data/calibration/jury-v2-negatives-raw.json', 'utf8'));
  const pub = data.pubs[0];
  const dbPub = await prisma.thinkTankPublication.findUnique({ where: { id: pub.id }, select: { sourceIds: true } });
  const cnt = await prisma.sourceChunk.count({ where: { sourceId: { in: dbPub?.sourceIds ?? [] } } });
  console.log('chunks for first pub sources:', cnt, '| sourceIds:', (dbPub?.sourceIds ?? []).length);
  await prisma.$disconnect();
})();
