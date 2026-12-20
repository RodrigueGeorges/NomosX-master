/**
 * embedding_v2 pre-switch validation (directive 2026-12-20 §3):
 *  1. 30 random v2 rows re-embedded fresh — cosine >= 0.99 each (self-consistency
 *     proof that the stored vectors are reproducible in the pinned space)
 *  2. retrieval sanity: for 10 known sources, a query built from their TITLE
 *     must rank them top-5 in embedding_v2 ANN search
 *  3. HNSW index rebuild on embedding_v2
 * Exit 0 only if all three pass. Prints every measured value — nothing invented.
 */
import prismaModule from '../lib/db.ts';
const prisma: any = (prismaModule as any).prisma ?? (prismaModule as any).default ?? prismaModule;

process.env.EMBEDDING_PROVIDER_PIN = process.env.EMBEDDING_PROVIDER_PIN || 'deepinfra';
const cos = (a: number[], b: number[]): number => {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  const dn = Math.sqrt(na) * Math.sqrt(nb);
  return dn > 0 ? d / dn : 0;
};
const parseVec = (v: any): number[] => typeof v === 'string' ? v.replace(/^\[|\]$/g, '').split(',').map(Number) : v;

(async () => {
  const { embedBatchDetailed } = await import('../lib/agent/semantic-engine.ts');
  let pass = true;

  // ── gate 1: 30 random reproducibility ──
  const rows: any[] = await prisma.$queryRawUnsafe(
    `SELECT id, title, abstract, embedding_v2::text v2t FROM "Source"
     WHERE embedding_v2 IS NOT NULL AND abstract IS NOT NULL AND length(abstract) > 200
     ORDER BY random() LIMIT 30`
  );
  if (rows.length < 30) { console.error(`seulement ${rows.length} lignes v2 — gate 1 impossible`); process.exit(2); }
  const texts = rows.map(r => `${r.title}\n\n${r.abstract || ''}`.trim().slice(0, 30000));
  const { embeddings } = await embedBatchDetailed(texts, 'search_document');
  console.log('── gate 1: reproductibilité (30 docs, cosinus frais vs stocké)');
  let min1 = 1;
  for (let i = 0; i < rows.length; i++) {
    const sim = cos(embeddings[i], parseVec(rows[i].v2t));
    min1 = Math.min(min1, sim);
    if (sim < 0.99) pass = false;
    console.log(`  ${sim >= 0.99 ? 'OK  ' : 'FAIL'} ${sim.toFixed(5)} — ${rows[i].title.slice(0, 55)}`);
  }
  console.log(`  gate 1 min=${min1.toFixed(5)} → ${min1 >= 0.99 ? 'VERT' : 'ROUGE'}`);

  // ── gate 2: title-query retrieval top-5 ──
  console.log('── gate 2: rappel top-5 sur requête-titre (10 sources)');
  const known: any[] = await prisma.$queryRawUnsafe(
    `SELECT id, title FROM "Source" WHERE embedding_v2 IS NOT NULL AND length(title) > 30
     ORDER BY random() LIMIT 10`
  );
  let hits = 0;
  for (const k of known) {
    const q = await embedBatchDetailed([k.title], 'search_query');
    const lit = `[${q.embeddings[0].join(',')}]`;
    const res: any[] = await prisma.$queryRawUnsafe(
      `SELECT id FROM "Source" WHERE embedding_v2 IS NOT NULL AND "deletedAt" IS NULL
       ORDER BY embedding_v2 <=> '${lit}'::vector LIMIT 5`
    );
    const rank = res.findIndex(r => r.id === k.id) + 1;
    if (rank > 0) hits++; else pass = false;
    console.log(`  ${rank > 0 ? 'OK  ' : 'FAIL'} rang=${rank || '>5'} — ${k.title.slice(0, 55)}`);
  }
  console.log(`  gate 2: ${hits}/10 en top-5 → ${hits === 10 ? 'VERT' : 'ROUGE'}`);

  // ── gate 3: index rebuild ──
  console.log('── gate 3: reconstruction index HNSW sur embedding_v2');
  try {
    await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS source_embedding_v2_hnsw`);
    await prisma.$executeRawUnsafe(`CREATE INDEX source_embedding_v2_hnsw ON "Source" USING hnsw (embedding_v2 vector_cosine_ops)`);
    console.log('  index HNSW créé — VERT');
  } catch (e) {
    pass = false;
    console.log(`  index creation failed: ${String((e as Error)?.message || e).slice(0, 150)} — ROUGE`);
  }

  console.log(`\nVERDICT: ${pass ? 'VALIDATION COMPLÈTE — bascule autorisée' : 'VALIDATION ÉCHOUÉE — pas de bascule'}`);
  await prisma.$disconnect();
  process.exit(pass ? 0 : 1);
})().catch(async (e) => {
  console.error('validation error:', e instanceof Error ? e.message : e);
  try { await prisma.$disconnect(); } catch {}
  process.exit(2);
});
