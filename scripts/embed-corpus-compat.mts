/**
 * Corpus vector-space compatibility gate (directive 2026-12-20).
 * Re-embeds 10 random corpus documents through the PINNED provider and
 * compares each fresh vector to the stored one. Cosine must be >= 0.99 for
 * ALL 10 — otherwise the provider is not bit-compatible with the corpus
 * space and the run must not launch. Usage:
 *   node --import tsx --env-file=.env.local scripts/embed-corpus-compat.mts <backend>
 * where <backend> is nvidia | deepinfra | nemotronlocal.
 */
import prismaModule from '../lib/db.ts';
// tsx/esm interop double-wraps the singleton — unwrap whichever layer carries the client
const prisma: any = (prismaModule as any).prisma ?? (prismaModule as any).default ?? prismaModule;

const backend = process.argv[2];
if (!backend) { console.error('usage: embed-corpus-compat.mts <backend>'); process.exit(2); }
process.env.EMBEDDING_PROVIDER_PIN = backend;

const cos = (a: number[], b: number[]): number => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
};

(async () => {
  const rows: Array<{ id: string; title: string; abstract: string | null; embeddings: number[] }> =
    await prisma.$queryRawUnsafe(
      `SELECT id, title, abstract, embedding_v2::text v2t FROM "Source"
       WHERE embedding_v2 IS NOT NULL
       AND abstract IS NOT NULL AND length(abstract) > 200
       ORDER BY random() LIMIT 10`
    );
  if (rows.length < 10) {
    console.error(`only ${rows.length} eligible corpus rows found — need 10`);
    process.exit(2);
  }

  const { embedBatchDetailed } = await import('../lib/agent/semantic-engine.ts');
  const texts = rows.map(r => `${r.title}\n\n${r.abstract || ''}`.trim());
  const { embeddings, model } = await embedBatchDetailed(texts, 'search_document');
  console.log(`provider served: ${model} (pin: ${backend})`);

  let allPass = true;
  const values: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const stored = (rows[i] as any).v2t.replace(/^\[|\]$/g, '').split(',').map(Number);
    const sim = cos(embeddings[i], stored);
    values.push(sim);
    const pass = sim >= 0.99;
    if (!pass) allPass = false;
    console.log(`  ${pass ? 'OK  ' : 'FAIL'} ${sim.toFixed(5)} — ${rows[i].title.slice(0, 60)}`);
  }
  console.log(`verdict: ${allPass ? 'COMPATIBLE — all 10 >= 0.99' : 'INCOMPATIBLE — at least one < 0.99'} | min=${Math.min(...values).toFixed(5)}`);
  await prisma.$disconnect();
  process.exit(allPass ? 0 : 1);
})().catch(async (e) => {
  console.error('compat check error:', e instanceof Error ? e.message : e);
  try { await prisma.$disconnect(); } catch {}
  process.exit(2);
});
