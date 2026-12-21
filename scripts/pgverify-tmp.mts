import prismaModule from '../lib/db.ts';
const prisma = (prismaModule as any).default ?? (prismaModule as any).prisma;

// pick a known v2 title from the corpus
const row: any = (await prisma.$queryRawUnsafe(`SELECT title FROM "Source" WHERE embedding_v2 IS NOT NULL AND title LIKE 'IRAN%MARITIME%' LIMIT 1`))?.[0];
const title = row?.title ?? "IRAN'S CHALLENGE TO THE U.S. IN THE MARITIME DOMAIN";
console.log(`known title: "${title}"`);

const se = await import('../lib/agent/semantic-engine.ts');
const results = await (se as any).semanticSearch(title, { limit: 5 });
console.log(`semanticSearch() real path: ${results.length} results`);
for (const r of results.slice(0, 5)) console.log(`  ${r.similarity.toFixed(3)} — ${r.title.slice(0, 80)}`);
console.log(results.length >= 1 ? 'TEST PASS: known-title query returns >= 1 result through the real pipeline path' : 'TEST FAIL');
process.exit(results.length >= 1 ? 0 : 1);
