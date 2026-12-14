/**
 * NomosX Index — our own source pool, queried first.
 *
 * Every source any scout ever retrieved is already persisted in the Source
 * table, embedded and model-tagged, and semantic-engine.ts already ships a
 * hybrid search over it (Postgres keyword arm + pgvector dense arm, fused by
 * Reciprocal Rank Fusion). Nothing called it: each run re-paid external
 * providers for documents we already held. This provider turns that table
 * into a first-class retrieval source, and the bulk ingesters in
 * scripts/index/ (OpenAlex snapshot, grey-literature harvesters) grow it
 * from open data dumps instead of metered API calls.
 *
 * Results keep their ORIGINAL id and provider so the scout's upsert is
 * idempotent (no provider rewrite, no duplicate row). Reads are frozen via
 * captureInput — the table is mutable, record/replay must not drift.
 * NOMOSX_INDEX=0 disables it.
 */

import { createHash } from 'node:crypto';
import { captureInput } from '../agent/frozen-inputs';

export interface IndexHit {
  id: string;
  provider: string;
  type: string;
  title: string;
  abstract: string | null;
  year: number | null;
  doi: string | null;
  url: string | null;
  pdfUrl: string | null;
  oaStatus: string | null;
  topics: string[];
  jelCodes: string[];
  citationCount: number | null;
  raw: unknown;
  /** Not persisted — marks provenance for scout stats. */
  fromIndex: true;
  indexScore: number;
}

type HybridFn = (query: string, opts: { limit?: number; minSimilarity?: number }) => Promise<Array<{ sourceId: string; hybridScore: number }>>;
type LoadFn = (ids: string[]) => Promise<Array<Record<string, any>>>;

async function defaultHybrid(): Promise<HybridFn> {
  const { hybridSearch } = await import('../agent/semantic-engine');
  return hybridSearch as unknown as HybridFn;
}

async function defaultLoad(): Promise<LoadFn> {
  const { prisma } = await import('../db');
  return (ids: string[]) => prisma.source.findMany({
    where: { id: { in: ids }, deletedAt: null },
    select: {
      id: true, provider: true, type: true, title: true, abstract: true, year: true, doi: true, url: true,
      pdfUrl: true, oaStatus: true, topics: true, jelCodes: true, citationCount: true, raw: true,
    },
  }) as unknown as Promise<Array<Record<string, any>>>;
}

/** Pure core — injectable for tests. Order follows the fused ranking. */
export async function queryIndex(query: string, limit: number, hybrid: HybridFn, load: LoadFn): Promise<IndexHit[]> {
  const fused = await hybrid(query, { limit, minSimilarity: 0.35 });
  if (!fused.length) return [];
  const rows = await load(fused.map(f => f.sourceId));
  const byId = new Map(rows.map(r => [String(r.id), r]));
  const out: IndexHit[] = [];
  for (const f of fused) {
    const r = byId.get(f.sourceId);
    if (!r || !String(r.title ?? '').trim()) continue;
    out.push({
      id: String(r.id),
      provider: String(r.provider ?? 'nomosx-index'),
      type: String(r.type ?? 'paper'),
      title: String(r.title),
      abstract: r.abstract ?? null,
      year: r.year ?? null,
      doi: r.doi ?? null,
      url: r.url ?? null,
      pdfUrl: r.pdfUrl ?? null,
      oaStatus: r.oaStatus ?? null,
      topics: Array.isArray(r.topics) ? r.topics : [],
      jelCodes: Array.isArray(r.jelCodes) ? r.jelCodes : [],
      citationCount: r.citationCount ?? null,
      raw: r.raw ?? {},
      fromIndex: true,
      indexScore: f.hybridScore,
    });
  }
  return out;
}

/**
 * HyDE — Hypothetical Document Embeddings (2026-12-13, opt-out via
 * NOMOSX_INDEX_HYDE=0). Funnel questions are long multi-clause abstractions;
 * embedding them directly dilutes the vector against the formal academic
 * register of the corpus. HyDE generates a short hypothetical abstract with
 * a cheap model and retrieves with `hyde + query` — documented +50%
 * precision/recall on exactly this register gap (Elastic production bench,
 * ACL 2023). Cost ~$0.0002/query. Failure falls back to the raw query —
 * retrieval must never depend on the generator.
 */
async function hydeExpand(query: string): Promise<string> {
  if (process.env.NOMOSX_INDEX_HYDE === '0') return query;
  try {
    const { callLLM } = await import('../llm/unified-llm');
    const res = await callLLM({
      messages: [
        { role: 'system', content: 'You write concise academic abstracts. Output ONLY the abstract text — no title, no commentary.' },
        { role: 'user', content: `Write a 120-word academic abstract of a paper that would perfectly answer this research question, using the formal vocabulary of the field:

"${query}"` },
      ],
      temperature: 0.3,
      maxTokens: 220,
      enableCache: true,
      task: 'editor_in_chief',
    });
    const hyde = (res.content || '').trim();
    if (hyde.length < 80) return query;
    return `${hyde}
${query}`;
  } catch {
    return query;
  }
}

// Time-boxed wrapper (2026-12-13): the index call has a 90s deadline and the
// scout fans out many queries; an unbounded HyDE generation under LLM
// congestion ate the whole budget and re-tripped the index timeouts. The
// generation gets HYDE_TIMEOUT_MS at most — past that, retrieval proceeds
// with the raw query (dense+sparse unaffected). Never hostage, by design.
const HYDE_TIMEOUT_MS = Math.max(5000, Number(process.env.NOMOSX_INDEX_HYDE_TIMEOUT_MS ?? 20000));
async function hydeExpandBounded(query: string): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      hydeExpand(query),
      new Promise<string>((resolve) => { timer = setTimeout(() => resolve(query), HYDE_TIMEOUT_MS); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function searchNomosxIndex(query: string, limit = 20): Promise<IndexHit[]> {
  if (process.env.NOMOSX_INDEX === '0') return [];
  const q = await hydeExpandBounded(query.trim());
  if (q.length < 3) return [];
  const key = createHash('md5').update(`${q}|${limit}`).digest('hex');
  try {
    return await captureInput(`index:search:${key}`, async () => queryIndex(q, limit, await defaultHybrid(), await defaultLoad()));
  } catch (err) {
    console.warn('[NomosX Index] search failed (non-blocking):', err instanceof Error ? err.message : err);
    return [];
  }
}
