import { prisma } from '../../lib/db';
async function main() {
  // drop the obsolete english-only gin if it exists (partial or complete)
  await prisma.$executeRawUnsafe(`DROP INDEX CONCURRENTLY IF EXISTS source_fts_gin`).catch(e => console.warn('drop:', String(e).slice(0, 100)));
  console.log('building multilingual FTS GIN...');
  const t = Date.now();
  await prisma.$executeRawUnsafe(`CREATE INDEX CONCURRENTLY IF NOT EXISTS source_fts_multilingual_gin ON "Source" USING gin (to_tsvector((CASE lower(coalesce(language,'en'))
      WHEN 'fr' THEN 'french'::regconfig
      WHEN 'es' THEN 'spanish'::regconfig
      WHEN 'pt' THEN 'portuguese'::regconfig
      WHEN 'de' THEN 'german'::regconfig
      WHEN 'it' THEN 'italian'::regconfig
      WHEN 'ru' THEN 'russian'::regconfig
      WHEN 'tr' THEN 'turkish'::regconfig
      ELSE 'english'::regconfig END), coalesce(title,'') || ' ' || coalesce(abstract,'')))`);
  console.log(`multilingual GIN done in ${((Date.now() - t) / 60000).toFixed(1)}min`);
  // partial index for the embedding driver's candidate selection: rows drop
  // out of it as they get vectors, so selection stays O(batch) even at 95%
  // coverage instead of seq-scanning nearly the whole table per batch
  const t3 = Date.now();
  await prisma.$executeRawUnsafe(`CREATE INDEX CONCURRENTLY IF NOT EXISTS source_unembedded_partial_idx ON "Source" (id) WHERE embedding IS NULL AND "deletedAt" IS NULL`);
  console.log(`partial selection index done in ${((Date.now() - t3) / 60000).toFixed(1)}min`);
  process.exit(0);
}
main().catch(e => { console.error('ERR', String(e).slice(0, 200)); process.exit(1); });
