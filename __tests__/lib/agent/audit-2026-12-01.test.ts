/**
 * Regression tests for the P0/P1 defects of the 2026-12-01 audit.
 * Each test fails on the pre-fix code.
 */
import { refreshRecencyQuota } from '@/lib/agent/pipeline-steps/rank-enrichment';
import { isRecentSource } from '@/lib/agent/corpus-quotas';
import { buildLinkCards } from '@/lib/agent/swarm-forecaster';

jest.mock('@/lib/db', () => ({ prisma: {} }));
jest.mock('@/lib/free-run', () => ({ paidScoutAllowed: () => true }));
jest.mock('@/lib/http-client', () => ({ fetchFromProvider: jest.fn(async () => ({ articles: [] })) }));

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('P0-1 — APITube boolean queries are sent verbatim', () => {
  const RADAR_QUERY = 'war OR sanctions OR coup OR "military strike" OR "armed conflict"';

  async function sentQuery(raw: boolean): Promise<string> {
    jest.resetModules();
    process.env.APITUBE_API_KEY = 'test-key';
    const http = await import('@/lib/http-client');
    const { searchAPITube } = await import('@/lib/providers/apitube-provider');
    await searchAPITube(RADAR_QUERY, 25, { raw });
    const url = String(jest.mocked(http.fetchFromProvider).mock.calls[0][1]);
    return new URL(url).searchParams.get('query') ?? '';
  }

  it('keeps OR operators and quoted phrases when raw', async () => {
    const q = await sentQuery(true);
    expect(q).toBe(RADAR_QUERY);
    expect(q).toContain(' OR ');
    expect(q).toContain('"military strike"');
  });

  it('still condenses natural-language scout queries (default path unchanged)', async () => {
    const q = await sentQuery(false);
    expect(q).not.toContain(' OR ');
  });
});

describe('P0-2 — recency quota describes the post-lane corpus', () => {
  const now = new Date();
  const fresh = (id: string) => ({ id, provider: 'bing-news', publishedAt: new Date(now.getTime() - 5 * 86400000).toISOString() });
  const old = (id: string) => ({ id, provider: 'openalex', year: now.getUTCFullYear() - 6 });

  it('a lane that adds fresh reports flips recent.met to true', () => {
    const stats: any = { corpusQuotas: { recent: { count: 1, required: 3, met: false } } };
    const corpus = [fresh('l1'), fresh('l2'), fresh('l3'), fresh('a'), old('b'), old('c')];
    const r = refreshRecencyQuota(stats, corpus, s => isRecentSource(s as any));
    expect(r).toMatchObject({ count: 4, required: 3, met: true, preLane: { count: 1, met: false } });
    expect(stats.corpusQuotas.recent.count).toBe(4); // what the gate reads
  });

  it('is a no-op when no recency quota was recorded', () => {
    const stats: any = {};
    expect(refreshRecencyQuota(stats, [fresh('x')], () => true)).toBeNull();
    expect(stats.corpusQuotas).toBeUndefined();
  });
});

describe('P0-3 — evidence cards are ranked against the asked question', () => {
  const sources = [
    { id: 'prestige', title: 'Theories of institutional change', qualityScore: 95, provider: 'openalex', url: 'https://journal.example/a' },
    { id: 'lane', title: 'Senate schedules vote on data privacy bill', qualityScore: 40, provider: 'bing-news', url: 'https://news.example/b' },
  ];
  const readings = [
    { sourceId: 'prestige', claims: ['Institutional change follows punctuated equilibrium across many policy domains.'] },
    { sourceId: 'lane', claims: ['The Senate scheduled a floor vote on the federal data privacy bill for March 2027.'] },
  ];

  it('with an empty chain, quality decides (pre-fix behaviour)', () => {
    const cards = buildLinkCards(sources, readings, []);
    expect(cards[0].id).toBe('prestige');
  });

  it('with the question claim, the on-question report ranks first', () => {
    const cards = buildLinkCards(sources, readings, [
      { claim: 'Will the Senate pass the federal data privacy bill by March 2027? Resolves YES if a floor vote passes.' },
    ]);
    expect(cards[0].id).toBe('lane');
    expect(cards[0].relevance ?? 0).toBeGreaterThan(cards[1].relevance ?? 0);
  });
});
