import { sparseSearch } from '@/lib/agent/semantic-engine';
import { prisma } from '@/lib/db';

jest.mock('@/lib/db', () => ({ prisma: { $queryRawUnsafe: jest.fn() } }));

it.each(['0', '1'])('preserves eligibility filters, ordering and query terms in lexical cache mode %s', async mode => {
  const env = jest.replaceProperty(process, 'env', { ...process.env, ENABLE_PG_FTS: '1', NOMOSX_FTS_CACHE: mode });
  try {
    const query = jest.mocked(prisma.$queryRawUnsafe);
    query.mockClear();
    query.mockResolvedValueOnce([{ id: 'w1', title: 'Budget', score: 0.5 }]);
    const hits = await sparseSearch('énergie & budget', { providers: ['openalex'], sourceIds: ['w1'], minQuality: 0, limit: 4 });
    expect(hits).toEqual([{ sourceId: 'w1', title: 'Budget', sparseScore: 0.5 }]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('@@ qq.q'), 'énergie & budget', 4, ['w1'], ['openalex'], 0);
    expect(query.mock.calls[0][0]).toContain('s."deletedAt" IS NULL');
    // multilingual: document stemming follows each row's language (uncached
    // mode only — cached rows carry it inside c.lex), while the tsquery is a
    // CONSTANT union across languages so the planner can serve the GIN as a
    // bitmapOr. A per-row tsquery cannot use any index (bench 2026-12-07:
    // p50 337s seq-scan).
    expect(query.mock.calls[0][0].includes("WHEN 'fr' THEN 'french'::regconfig")).toBe(mode === '0');
    expect(query.mock.calls[0][0]).not.toContain('CROSS JOIN LATERAL');
    expect(query.mock.calls[0][0]).toContain("to_tsquery('french'::regconfig, $1) || to_tsquery('spanish'::regconfig, $1)");
    expect(query.mock.calls[0][0]).toContain('s.provider = ANY($4::text[])');
    expect(query.mock.calls[0][0]).toContain('s.id = ANY($3::text[])');
    expect(query.mock.calls[0][0]).toContain('s."qualityScore" >= $5');
    expect(query.mock.calls[0][0]).toContain('ORDER BY score DESC, s.id');
    expect(query.mock.calls[0][0].includes('JOIN public.source_lexical_cache')).toBe(mode === '1');
  } finally {
    env.restore();
  }
});
