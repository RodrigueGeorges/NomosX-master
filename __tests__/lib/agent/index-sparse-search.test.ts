import { sparseSearch } from '@/lib/agent/semantic-engine';
import { prisma } from '@/lib/db';

jest.mock('@/lib/db', () => ({ prisma: { $queryRawUnsafe: jest.fn() } }));

it('keeps accented keywords and corpus filters when querying the GIN expression', async () => {
  const env = jest.replaceProperty(process, 'env', { ...process.env, ENABLE_PG_FTS: '1' });
  try {
    const query = jest.mocked(prisma.$queryRawUnsafe);
    query.mockResolvedValueOnce([{ id: 'w1', title: 'Budget', score: 0.5 }]);
    const hits = await sparseSearch('énergie | budget', { providers: ['openalex'], sourceIds: ['w1'], minQuality: 0, limit: 4 });
    expect(hits).toEqual([{ sourceId: 'w1', title: 'Budget', sparseScore: 0.5 }]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('@@ qq.q'), 'énergie | budget', 4, ['w1'], ['openalex'], 0);
    expect(query.mock.calls[0][0]).toContain('s."deletedAt" IS NULL');
    // multilingual: stemming follows each row's language, tsquery uses the same per-row config
    expect(query.mock.calls[0][0]).toContain("WHEN 'fr' THEN 'french'::regconfig");
    expect(query.mock.calls[0][0]).toContain('CROSS JOIN LATERAL');
    expect(query.mock.calls[0][0]).not.toContain("to_tsquery('english'");
  } finally {
    env.restore();
  }
});
