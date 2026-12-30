try { (process as any).loadEnvFile('.env.local'); } catch {}
const { PrismaClient } = await import('@prisma/client');
const prisma = new PrismaClient();
const sigs = await prisma.signal.findMany({ select:{id:true,title:true,status:true,detectedAt:true}, orderBy:{detectedAt:'desc'}, take:15 });
for (const s of sigs) console.log(s.id,'|',s.status,'|',s.detectedAt.toISOString().slice(0,10),'|',s.title.slice(0,90));
const vs = await prisma.vertical.findMany({ select:{id:true,name:true,slug:true} });
console.log('VERTICALS:', JSON.stringify(vs));
console.log('publications:', await prisma.thinkTankPublication.count());
await prisma.$disconnect();
