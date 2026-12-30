/**
 * Harvard Dataverse datasets, through DataCite where Harvard registers them
 * (DOI prefix 10.7910, metadata CC0). Its own API refuses programs with a 403.
 */
import { fetchFromProvider } from '../../http-client';

const text = s => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

export async function searchDataverse(query, limit = 100) {
  try {
    const url = `https://api.datacite.org/dois?query=${encodeURIComponent(query)}&prefix=10.7910&resource-type-id=dataset&page[size]=${Math.min(limit, 100)}`;
    const data = await fetchFromProvider('datacite', url, { timeout: 20000, retries: 1 });
    return (data?.data ?? []).map(d => d.attributes ?? {}).filter(a => a.doi && a.titles?.[0]?.title).map(a => ({
      id: `dataverse:${a.doi}`,
      provider: 'dataverse',
      type: 'dataset',
      title: text(a.titles[0].title),
      abstract: text((a.descriptions ?? []).map(x => x.description).join(' ')) || null,
      url: `https://doi.org/${a.doi}`,
      doi: a.doi,
      year: a.publicationYear ?? null,
      publishedDate: a.published ?? null,
      authors: (a.creators ?? []).map(c => ({ name: c.name })),
      institutions: ['Harvard Dataverse'],
      oaStatus: 'open',
      raw: a,
    }));
  } catch (err) {
    console.warn(`[SCOUT/Dataverse] ${err?.message ?? err}`);
    return [];
  }
}
