/**
 * Harvard Dataverse, asked directly (no key). It used to be an OpenAlex search
 * relabelled "dataverse": none of its results were datasets from Dataverse.
 */
import { fetchFromProvider } from '../../http-client';

const text = s => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

export async function searchDataverse(query, limit = 100) {
  try {
    const url = `https://dataverse.harvard.edu/api/search?q=${encodeURIComponent(query)}&type=dataset&per_page=${Math.min(limit, 100)}`;
    const data = await fetchFromProvider('dataverse', url, { timeout: 20000, retries: 1 });
    return (data?.data?.items ?? []).filter(d => d.type === 'dataset' && d.url).map(d => ({
      id: `dataverse:${d.global_id ?? d.url}`,
      provider: 'dataverse',
      type: 'dataset',
      title: text(d.name),
      abstract: text(d.description) || null,
      url: d.url,
      doi: String(d.global_id ?? '').replace(/^doi:/, '') || null,
      year: d.published_at ? new Date(d.published_at).getFullYear() : null,
      publishedDate: d.published_at ?? null,
      authors: (d.authors ?? []).map(name => ({ name })),
      institutions: d.name_of_dataverse ? [d.name_of_dataverse] : [],
      oaStatus: 'open',
      raw: d,
    }));
  } catch (err) {
    console.warn(`[SCOUT/Dataverse] ${err?.message ?? err}`);
    return [];
  }
}

export default { searchDataverse };
