/**
 * Semantic Scholar passages + citation stance — free (API key is free).
 *
 * 1. searchS2Snippets: /graph/v1/snippet/search returns the matching PASSAGE
 *    (title, abstract or body text, with section) instead of a whole record,
 *    so the analyst can cite a sentence, not an abstract. Free equivalent of
 *    Scite/Consensus full-text search over S2's open-access body text.
 *
 * 2. citationStance: /graph/v1/paper/{id}/citations returns, for every citing
 *    paper, the sentences in which it cites the target (contexts) and S2's
 *    intent labels. We classify each context against a claim with the LOCAL
 *    NLI model into supports / contradicts / neutral — our own "smart
 *    citations", feeding the counter-evidence criterion. No subscription.
 *
 * Both are gated on SEMANTICSCHOLAR_API_KEY (the shared unauthenticated pool
 * is too throttled for production) and fail soft (empty result).
 */

import { env } from '../env';
import { fetchFromProvider } from '../http-client';

const S2 = 'https://api.semanticscholar.org/graph/v1';

function headers(): Record<string, string> | null {
  const key = env.SEMANTICSCHOLAR_API_KEY;
  return key ? { 'x-api-key': key } : null;
}

export interface S2SnippetHit {
  id: string;
  provider: 's2-snippets';
  type: 'paper';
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
  raw: { passage: string; section: string | null; snippetKind: string | null; corpusId: string; score: number | null; authors: Array<{ name: string }> };
}

/** Pure mapper — S2 snippet API row → scout source. */
export function mapSnippet(row: any): S2SnippetHit | null {
  const paper = row?.paper ?? {};
  const snip = row?.snippet ?? {};
  const text = String(snip.text ?? '').trim();
  const corpusId = String(paper.corpusId ?? '');
  const title = String(paper.title ?? '').trim();
  if (!text || !corpusId || !title) return null;
  const section = snip.section ?? snip.annotations?.sections?.[0]?.text ?? null;
  return {
    id: `s2:corpus:${corpusId}`,
    provider: 's2-snippets',
    type: 'paper',
    title,
    // The passage IS the evidence: put it where downstream readers look.
    abstract: section ? `[${section}] ${text}` : text,
    year: paper.year ?? null,
    doi: paper.externalIds?.DOI ?? null,
    url: `https://www.semanticscholar.org/p/${corpusId}`,
    pdfUrl: paper.openAccessInfo?.url ?? null,
    oaStatus: paper.openAccessInfo?.status ?? null,
    topics: [],
    jelCodes: [],
    citationCount: paper.citationCount ?? null,
    raw: {
      passage: text,
      section: section ? String(section) : null,
      snippetKind: snip.snippetKind ?? null,
      corpusId,
      score: typeof row.score === 'number' ? row.score : null,
      authors: (paper.authors ?? []).map((a: any) => ({ name: String(a?.name ?? '') })).filter((a: any) => a.name),
    },
  };
}

export async function searchS2Snippets(query: string, limit = 10): Promise<S2SnippetHit[]> {
  const h = headers();
  if (!h || query.trim().length < 3) return [];
  const url = `${S2}/snippet/search?query=${encodeURIComponent(query.slice(0, 300))}&limit=${Math.min(limit, 50)}`;
  try {
    const data: any = await fetchFromProvider('s2-snippets', url, { headers: h, timeout: 20000, retries: 1 });
    const seen = new Set<string>();
    const out: S2SnippetHit[] = [];
    for (const row of data?.data ?? []) {
      const hit = mapSnippet(row);
      // One passage per paper: the scout dedupes on id anyway, keep the best-ranked.
      if (hit && !seen.has(hit.id)) { seen.add(hit.id); out.push(hit); }
    }
    return out;
  } catch (err) {
    console.warn('[S2 snippets] failed (non-blocking):', err instanceof Error ? err.message : err);
    return [];
  }
}

export interface CitationContext {
  citingTitle: string;
  citingYear: number | null;
  citingId: string;
  context: string;
  intents: string[];
  isInfluential: boolean;
}

/** Pure flattener — one entry per citing sentence. */
export function flattenCitations(data: any): CitationContext[] {
  const out: CitationContext[] = [];
  for (const row of data?.data ?? []) {
    const p = row?.citingPaper ?? {};
    for (const ctx of row?.contexts ?? []) {
      const c = String(ctx ?? '').trim();
      if (c.length < 30) continue;
      out.push({
        citingTitle: String(p.title ?? ''),
        citingYear: p.year ?? null,
        citingId: String(p.paperId ?? ''),
        context: c,
        intents: Array.isArray(row.intents) ? row.intents.map(String) : [],
        isInfluential: Boolean(row.isInfluential),
      });
    }
  }
  return out;
}

export async function fetchCitationContexts(paperId: string, limit = 100): Promise<CitationContext[]> {
  const h = headers();
  if (!h || !paperId) return [];
  const url = `${S2}/paper/${encodeURIComponent(paperId)}/citations?fields=contexts,intents,isInfluential,title,year&limit=${Math.min(limit, 1000)}`;
  try {
    return flattenCitations(await fetchFromProvider('s2-citations', url, { headers: h, timeout: 20000, retries: 1 }));
  } catch (err) {
    console.warn('[S2 citations] failed (non-blocking):', err instanceof Error ? err.message : err);
    return [];
  }
}

export type Stance = 'supports' | 'contradicts' | 'neutral';
export interface StancedCitation extends CitationContext { stance: Stance; confidence: number }

type NliFn = (claim: string, text: string) => Promise<{ verdict: string; confidence: number }>;

/**
 * Classify citing sentences against a claim. Only confident local-NLI
 * verdicts count (≥ 0.6); the rest is neutral. Influential citations first.
 */
export async function classifyCitationStance(claim: string, contexts: CitationContext[], nli?: NliFn, max = 40): Promise<StancedCitation[]> {
  const run: NliFn = nli ?? (async (c, t) => (await import('../agent/nli-engine')).classifyNLI(c, t));
  const ordered = [...contexts].sort((a, b) => Number(b.isInfluential) - Number(a.isInfluential)).slice(0, max);
  const out: StancedCitation[] = [];
  for (const ctx of ordered) {
    const r = await run(claim, ctx.context);
    const stance: Stance = r.confidence >= 0.6 && r.verdict === 'entailment' ? 'supports'
      : r.confidence >= 0.6 && r.verdict === 'contradiction' ? 'contradicts' : 'neutral';
    out.push({ ...ctx, stance, confidence: r.confidence });
  }
  return out;
}

/** Contradicting citations of a paper for a claim — counter-evidence feed. */
export async function findContradictingCitations(paperId: string, claim: string): Promise<StancedCitation[]> {
  const ctx = await fetchCitationContexts(paperId);
  return (await classifyCitationStance(claim, ctx)).filter(c => c.stance === 'contradicts');
}
