import { queryIndex } from '@/lib/providers/nomosx-index';

describe('NomosX index provider', () => {
  const rows = [
    { id: 'https://openalex.org/W1', provider: 'openalex', type: 'paper', title: 'Central bank independence', abstract: 'A', year: 2021, doi: '10.1/x', url: 'u1', pdfUrl: null, oaStatus: 'gold', topics: ['t'], jelCodes: [], citationCount: 12, raw: { authors: [{ name: 'A' }] } },
    { id: 'worldbank-dr:123', provider: 'worldbank-dr', type: 'report', title: 'Debt report', abstract: null, year: 2025, doi: null, url: 'u2', pdfUrl: null, oaStatus: null, topics: [], jelCodes: [], citationCount: null, raw: {} },
    { id: 'empty', provider: 'x', type: 'paper', title: '   ', abstract: null, year: null, doi: null, url: null, pdfUrl: null, oaStatus: null, topics: [], jelCodes: [], citationCount: null, raw: {} },
  ];

  it('returns stored rows in fused order with their ORIGINAL id and provider (idempotent upsert)', async () => {
    const hits = await queryIndex('debt', 10,
      async () => [{ sourceId: 'worldbank-dr:123', hybridScore: 0.03 }, { sourceId: 'https://openalex.org/W1', hybridScore: 0.02 }, { sourceId: 'empty', hybridScore: 0.01 }, { sourceId: 'gone', hybridScore: 0.005 }],
      async (ids) => rows.filter(r => ids.includes(r.id)));
    expect(hits.map(h => h.id)).toEqual(['worldbank-dr:123', 'https://openalex.org/W1']);
    expect(hits[1].provider).toBe('openalex');
    expect(hits[1].raw).toEqual({ authors: [{ name: 'A' }] });
    expect(hits.every(h => h.fromIndex)).toBe(true);
  });

  it('returns nothing when the index has no match', async () => {
    expect(await queryIndex('q', 5, async () => [], async () => rows)).toEqual([]);
  });
});
