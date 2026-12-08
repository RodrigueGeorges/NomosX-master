import { prisma } from '../../lib/db';
async function main() {
  console.log('start', new Date().toISOString());
  // session memory for the build
  await prisma.$executeRawUnsafe(`SET maintenance_work_mem = '1GB'`);
  console.log('building HNSW vector index...');
  const t1 = Date.now();
  await prisma.$executeRawUnsafe(`CREATE INDEX CONCURRENTLY IF NOT EXISTS source_embedding_hnsw_idx ON "Source" USING hnsw (embedding vector_cosine_ops)`);
  console.log(`HNSW done in ${((Date.now() - t1) / 60000).toFixed(1)}min`);
  console.log('building FTS GIN index...');
  const t2 = Date.now();
  await prisma.$executeRawUnsafe(`CREATE INDEX CONCURRENTLY IF NOT EXISTS source_fts_gin ON "Source" USING gin (to_tsvector('english', coalesce(title,'') || ' ' || coalesce(abstract,'')))`);
  console.log(`GIN done in ${((Date.now() - t2) / 60000).toFixed(1)}min`);
  const v = await prisma.$queryRawUnsafe<any[]>(`SELECT c.relname, x.indisvalid FROM pg_class c JOIN pg_index x ON x.indexrelid = c.oid JOIN pg_class t ON t.oid = x.indrelid WHERE t.relname = 'Source' AND c.relname IN ('source_embedding_hnsw_idx','source_fts_gin')`);
  console.log('validity:', JSON.stringify(v));
  process.exit(0);
}
main().catch(e => { console.error('ERR', String(e).slice(0, 300)); process.exit(1); });
