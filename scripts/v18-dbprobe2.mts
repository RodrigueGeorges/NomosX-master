try { (process as any).loadEnvFile('.env.local'); } catch {}
const { PrismaClient } = await import('@prisma/client');
const prisma = new PrismaClient();
const rows = await prisma.thinkTankPublication.groupBy({ by:['type'], _count:true, orderBy:{_count:{type:'desc'}} });
console.log(JSON.stringify(rows));
const sample = await prisma.thinkTankPublication.findMany({ select:{id:true,publicId:true,type:true,trustScore:true,qualityScore:true,citationCoverage:true,wordCount:true,status:true,tweetedAt:true,signalId:true,verticalId:true,publishedAt:true}, orderBy:{publishedAt:'desc'}, take:5 });
console.log(JSON.stringify(sample,null,1));
await prisma.$disconnect();
