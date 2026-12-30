/**
 * Our own index, read before the web. One paper per query: enough to bring in
 * research, not enough to crowd out this week's events.
 */
import { invertedIndexToText, isWordListAbstract } from '../../text';
import { http } from './http';
import { retractedLocally } from './retractions';
import type { WebPage } from './types';

/** An abstract shorter than this rarely holds a checkable finding. */
const MIN_ABSTRACT = 600;

interface Hit { title: string; abstract: string | null; year: number | null; doi: string | null; url: string | null; raw?: any }
interface CorpusDeps {
  find: (query: string, limit: number) => Promise<Hit[]>;
  isRetracted: (doi: string) => Promise<boolean>;
  /** The exact abstract again, for a row stored damaged. Null: the paper is not used. */
  restore: (doi: string) => Promise<string | null>;
}

const venue = (raw: any): string | undefined =>
  raw?.primary_location?.source?.display_name ?? raw?.host_venue?.display_name ?? raw?.publisher ?? undefined;

export async function searchCorpus(query: string, deps: CorpusDeps, limit = 1): Promise<WebPage[]> {
  const out: WebPage[] = [];
  for (const h of await deps.find(query, 12)) {
    if (out.length >= limit) break;
    const url = h.doi ? `https://doi.org/${h.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//, '')}` : h.url;
    const damaged = isWordListAbstract(h.abstract);
    const text = damaged ? (h.doi ? await deps.restore(h.doi) : null) : h.abstract;
    if (!url || (text ?? '').length < MIN_ABSTRACT) continue;
    if (h.raw?.is_retracted === true || (h.doi && await deps.isRetracted(h.doi))) continue;
    out.push({ title: h.title, url, text: text!, date: h.year ? String(h.year) : undefined, publisher: venue(h.raw), type: 'academic paper, read as abstract' });
  }
  return out;
}

/** Local copy first, then the online check. A paper nobody could check is left out, like a retracted one. */
export async function isRetracted(doi: string): Promise<boolean> {
  const local = retractedLocally(doi);
  if (local !== null) return local;
  const { checkRetraction } = await import('../retraction-watch');
  const check = await checkRetraction(doi, doi);
  return check.isRetracted || check.checkedVia === 'skipped';
}

export async function restoreAbstract(doi: string): Promise<string | null> {
  const key = process.env.OPENALEX_API_KEY ? `&api_key=${encodeURIComponent(process.env.OPENALEX_API_KEY)}` : '';
  const bare = doi.replace(/^https?:\/\/(dx\.)?doi\.org\//, '');
  try {
    const d = await http.get(`https://api.openalex.org/works?filter=doi:${encodeURIComponent(bare)}&select=abstract_inverted_index${key}`);
    return invertedIndexToText(d?.results?.[0]?.abstract_inverted_index);
  } catch { return null; }
}

export async function liveCorpus(query: string): Promise<WebPage[]> {
  // The query expansion would spend outside the ledger. The raw query is enough here.
  process.env.NOMOSX_INDEX_HYDE = '0';
  const { searchNomosxIndex } = await import('../../providers/nomosx-index');
  return searchCorpus(query, { find: searchNomosxIndex, isRetracted, restore: restoreAbstract });
}
