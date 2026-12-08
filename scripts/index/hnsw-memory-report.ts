import { prisma } from '../../lib/db';
async function main() {
  const r = await prisma.$queryRawUnsafe<any[]>(`
    SELECT pg_relation_size('source_embedding_hnsw_idx') ::bigint AS hnsw_bytes,
           pg_relation_size('source_fts_multilingual_gin') ::bigint AS gin_bytes,
           pg_database_size(current_database()) AS db_bytes`);
  const mem = await prisma.$queryRawUnsafe<any[]>(`SELECT name, setting, unit FROM pg_settings WHERE name IN ('shared_buffers','effective_cache_size','work_mem','max_connections')`).catch(() => [{ name: 'unavailable', setting: '?', unit: '' }]);
  const idx = await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::int embedded FROM "Source" WHERE embedding IS NOT NULL AND "embeddingModel" = 'nemotron-3.5-embed-1b'`);
  console.log(JSON.stringify({ sizes: r[0], memory_settings: mem, embedded: idx[0].embedded }, (k, v) => typeof v === "bigint" ? Number(v) : v, 1));
  process.exit(0);
}
main().catch(e => { console.error(e.message); process.exit(1); });
