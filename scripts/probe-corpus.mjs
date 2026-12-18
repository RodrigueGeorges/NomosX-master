import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();
// publication -> draft/pipeline run -> sources
const pub = await prisma.thinkTankPublication.findFirst({
  where: { id: 'cmuboaeql013jbahnbdmyy9gj' },
  select: { id: true, draftId: true, verticalId: true },
});
console.log('pub keys:', JSON.stringify(pub));
if (pub?.draftId) {
  const draft = await prisma.draft.findUnique({ where: { id: pub.draftId }, select: { id: true, pipelineRunId: true, sourceIds: true } }).catch(e => ({ err: e.message?.slice(0, 80) }));
  console.log('draft:', JSON.stringify(draft)?.slice(0, 250));
}
// probe tables
const scCount = await prisma.sourceContent?.count?.().catch(() => 'n/a');
console.log('sourceContent count:', scCount);
await prisma.$disconnect();
