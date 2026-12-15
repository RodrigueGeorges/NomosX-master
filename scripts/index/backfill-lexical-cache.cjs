'use strict';

const { PrismaClient } = require('@prisma/client');

async function backfill(db) {
  let cursor = null;
  let inserted = 0;
  do {
    // The trigger owns concurrent insert/update maintenance. Lock each short
    // page against edits/deletes and never replace a newer trigger entry.
    const [page] = await db.$queryRawUnsafe(`WITH batch AS MATERIALIZED (
      SELECT id,title,abstract,language FROM public."Source"
      WHERE ($1::text IS NULL OR id > $1) ORDER BY id LIMIT 500 FOR SHARE
    ), written AS (
      INSERT INTO public.source_lexical_cache (id,lex)
      SELECT id,to_tsvector((CASE lower(coalesce(language,'en')) WHEN 'fr' THEN 'french'::regconfig WHEN 'es' THEN 'spanish'::regconfig WHEN 'pt' THEN 'portuguese'::regconfig WHEN 'de' THEN 'german'::regconfig WHEN 'it' THEN 'italian'::regconfig WHEN 'ru' THEN 'russian'::regconfig WHEN 'tr' THEN 'turkish'::regconfig ELSE 'english'::regconfig END),coalesce(title,'') || ' ' || coalesce(abstract,''))
      FROM batch ON CONFLICT (id) DO NOTHING RETURNING id
    ) SELECT (SELECT max(id) FROM batch) AS cursor, count(*)::int AS n FROM written`, cursor);
    cursor = page.cursor;
    inserted += page.n;
  } while (cursor !== null);
  const [coverage] = await db.$queryRawUnsafe(`SELECT count(*)::int AS missing
    FROM public."Source" s LEFT JOIN public.source_lexical_cache c USING (id) WHERE c.id IS NULL`);
  if (coverage.missing) throw Error(`Incomplete lexical cache: ${coverage.missing} missing`);
  await db.$executeRawUnsafe('ANALYZE public.source_lexical_cache');
  console.log(JSON.stringify({ inserted, ...coverage }));
}

if (require.main === module) {
  const db = new PrismaClient();
  backfill(db).catch(err => { console.error(err.message); process.exitCode = 1; }).finally(() => db.$disconnect());
}

module.exports = { backfill };
