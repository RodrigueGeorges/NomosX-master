import { config } from 'dotenv';
config({ path: '.env.local' });
process.env.EMBEDDING_STORE_COLUMN = 'embedding_v2';
import prismaModule from '../lib/db.ts';
const prisma = (prismaModule as any).default ?? (prismaModule as any).prisma;
const { embedTextDetailed } = await import('../lib/agent/semantic-engine.ts');

// 5 real v13 queries — the two subjects + actual query-variation shapes the scout used
const QUERIES = [
  'How do asymmetric naval strategies affect regional power dynamics in the Persian Gulf during periods of heightened tension?',
  'How does the normalization of relations between Arab states and Israel affect regional security architecture?',
  'asymmetric naval warfare strait of hormuz iran',
  'Abraham Accords normalization Gulf states security cooperation',
  'naval power projection deterrence Gulf region',
];

for (const q of QUERIES) {
  const { embedding, model } = await embedTextDetailed(q, 'search_query');
  const lit = `[${embedding.join(',')}]`;
  console.log(`\nquery: "${q.slice(0, 70)}..." input_type=search_query dims=${embedding.length} queryModel='${model}'`);

  // EXACT run SQL (v2 mode as written today): storeCol filter + model equality + minSim 0.3
  const rowsOld = await prisma.$queryRawUnsafe<Array<{ id: string }>>(`
    SELECT s.id, 1 - (s.embedding_v2 <=> '${lit}'::vector) AS similarity
    FROM "Source" s
    WHERE s.embedding_v2 IS NOT NULL AND s.embedding IS NOT NULL AND s."embeddingModel" = '${model}'
    ORDER BY s.embedding_v2 <=> '${lit}'::vector
    LIMIT 40`);
  console.log(`  SQL-as-run (model filter '${model}'): ${rowsOld.length} rows returned pre-threshold`);

  // fixed SQL: v2 column is the space contract — no model equality filter
  const rowsNew = await prisma.$queryRawUnsafe<Array<{ id: string; title: string; similarity: number }>>(`
    SELECT s.id, s.title, 1 - (s.embedding_v2 <=> '${lit}'::vector) AS similarity
    FROM "Source" s
    WHERE s.embedding_v2 IS NOT NULL
    ORDER BY s.embedding_v2 <=> '${lit}'::vector
    LIMIT 10`);
  const above = rowsNew.filter(r => Number(r.similarity) >= 0.3);
  console.log(`  SQL-fixed (column=embedding_v2 IS NOT NULL only): ${rowsNew.length} rows, ${above.length} >= 0.3 — top: ${rowsNew.slice(0, 3).map(r => `${Number(r.similarity).toFixed(3)} "${r.title.slice(0, 55)}"`).join(' | ')}`);
}
process.exit(0);
