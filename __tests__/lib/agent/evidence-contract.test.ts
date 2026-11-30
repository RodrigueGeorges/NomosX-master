/**
 * Evidence contract — typed needs, provider classes, domain allowlist,
 * composition contract, web corroboration, refill queries.
 */
import {
  deriveEvidenceNeeds,
  providerClass,
  isProviderInDomain,
  domainShare,
  webCorroboration,
  evaluateCompositionContract,
  evaluateForecastSufficiency,
  needScoutQueries,
} from '@/lib/agent/evidence-contract';

const recent = () => ({ publishedAt: new Date().toISOString() });
const old = { publishedAt: new Date(Date.now() - 3 * 365 * 86400_000).toISOString() };

describe('deriveEvidenceNeeds', () => {
  it('forecast question → news + official critical, base_rate + markets advisory', () => {
    const needs = deriveEvidenceNeeds('Will Vox enter Spain\'s national cabinet by March 2027?');
    const map = Object.fromEntries(needs.map(n => [n.type, n.critical]));
    expect(map.news).toBe(true);
    expect(map.official).toBe(true);
    expect(map.base_rate).toBe(false);
    expect(map.markets).toBe(false);
  });

  it('quantitative question adds series need', () => {
    const needs = deriveEvidenceNeeds('Will inflation rate fall below 2 percent in the euro area?');
    expect(needs.some(n => n.type === 'series')).toBe(true);
  });

  it('purely descriptive mechanism question → academic only, not applied', () => {
    const needs = deriveEvidenceNeeds('How does organizational culture shape institutional memory?');
    expect(needs.every(n => !n.critical)).toBe(true);
    expect(needs.some(n => n.type === 'academic')).toBe(true);
  });
});

describe('providerClass', () => {
  it('classifies news, official, series, academic, web', () => {
    expect(providerClass('bing-news')).toBe('news');
    expect(providerClass('independent-media')).toBe('news');
    expect(providerClass('boe')).toBe('official');
    expect(providerClass('eur-lex')).toBe('official');
    expect(providerClass('worldbank-data')).toBe('series');
    expect(providerClass('openalex')).toBe('academic');
    expect(providerClass('searxng')).toBe('web');
    expect(providerClass('brookings')).toBe('thinktank');
    expect(providerClass('unknown-xyz')).toBe('academic');
    expect(providerClass(null)).toBe('academic');
  });
});

describe('domain allowlist', () => {
  it('biomedical providers are out-of-domain for politics', () => {
    expect(isProviderInDomain('pubmed', 'politics')).toBe(false);
    expect(isProviderInDomain('europepmc', 'geopolitics')).toBe(false);
    expect(isProviderInDomain('pubmed', 'health')).toBe(true);
    expect(isProviderInDomain('openalex', 'politics')).toBe(true);
  });

  it('regional providers scoped to their regions', () => {
    expect(isProviderInDomain('wanfang', 'politics')).toBe(false);
    expect(isProviderInDomain('wanfang', 'asia')).toBe(true);
    expect(isProviderInDomain('legifrance', 'france')).toBe(true);
    expect(isProviderInDomain('legifrance', 'geopolitics')).toBe(false);
  });

  it('default domain admits everything', () => {
    expect(isProviderInDomain('pubmed', 'default')).toBe(true);
    expect(isProviderInDomain('wanfang', '')).toBe(true);
  });
});

describe('webCorroboration', () => {
  it('single web provider = uncorroborated', () => {
    const s = [{ provider: 'searxng', ...recent() }, { provider: 'searxng', ...recent() }, { provider: 'openalex' }];
    expect(webCorroboration(s).corroborated).toBe(false);
    expect(webCorroboration(s).distinctProviders).toBe(1);
  });

  it('two distinct providers = corroborated', () => {
    const s = [{ provider: 'bing-news', ...recent() }, { provider: 'searxng', ...recent() }];
    expect(webCorroboration(s).corroborated).toBe(true);
  });

  it('no web sources = trivially corroborated', () => {
    expect(webCorroboration([{ provider: 'openalex' }]).corroborated).toBe(true);
  });
});

describe('evaluateCompositionContract', () => {
  const goodCorpus = [
    { provider: 'bing-news', title: 'Vox coalition talks', ...recent() },
    { provider: 'bing-news', title: 'Abascal statement', ...recent() },
    { provider: 'independent-media', title: 'Spain coalition analysis', ...recent() },
    { provider: 'boe', title: 'Ley orgánica electoral' },
    { provider: 'openalex', title: 'Far right coalitions in Europe' },
  ];

  it('met when ≥3 recent news + ≥1 official/series + ≥70% domain', () => {
    const r = evaluateCompositionContract({ question: 'Will Vox enter Spain\'s cabinet by 2027?', sources: goodCorpus, domain: 'politics' });
    expect(r.applied).toBe(true);
    expect(r.met).toBe(true);
    expect(r.missing).toEqual([]);
    expect(r.counts.newsRecent).toBe(3);
    expect(r.counts.officialOrSeries).toBe(1);
  });

  it('need_unfilled:news when <3 recent news sources', () => {
    const s = [...goodCorpus.slice(0, 2), { provider: 'openalex', title: 'x', ...old }, goodCorpus[3]];
    const r = evaluateCompositionContract({ question: 'Will Vox enter Spain\'s cabinet by 2027?', sources: s, domain: 'politics' });
    expect(r.missing).toContain('need_unfilled:news');
  });

  it('stale news does not count toward recency', () => {
    const s = [
      { provider: 'bing-news', title: 'a', ...old },
      { provider: 'bing-news', title: 'b', ...old },
      { provider: 'bing-news', title: 'c', ...old },
      { provider: 'boe', title: 'x' },
    ];
    const r = evaluateCompositionContract({ question: 'Will X happen by 2027?', sources: s, domain: 'politics' });
    expect(r.missing).toContain('need_unfilled:news');
  });

  it('need_unfilled:official_or_series when no official/series source', () => {
    const s = goodCorpus.filter(x => x.provider !== 'boe');
    const r = evaluateCompositionContract({ question: 'Will Vox enter Spain\'s cabinet by 2027?', sources: s, domain: 'politics' });
    expect(r.missing).toContain('need_unfilled:official_or_series');
  });

  it('need_unfilled:domain_majority when <70% in-domain', () => {
    const s = [
      ...goodCorpus,
      { provider: 'pubmed', title: 'vaccine' }, { provider: 'wanfang', title: 'w' },
      { provider: 'zbmath', title: 'z' }, { provider: 'gbif', title: 'g' },
    ];
    const r = evaluateCompositionContract({ question: 'Will Vox enter Spain\'s cabinet by 2027?', sources: s, domain: 'politics' });
    expect(r.missing).toContain('need_unfilled:domain_majority');
  });

  it('not applied to descriptive questions', () => {
    const r = evaluateCompositionContract({ question: 'How does organizational culture shape memory?', sources: [] });
    expect(r.applied).toBe(false);
    expect(r.met).toBe(true);
  });
});

describe('needScoutQueries', () => {
  it('emits deterministic entity-anchored queries per motif', () => {
    const qs = needScoutQueries(['need_unfilled:news', 'need_unfilled:official_or_series'], 'Will Vox enter Spain\'s national cabinet by 2027?', 'politics');
    expect(qs).toHaveLength(2);
    expect(qs[0].motif).toBe('need_unfilled:news');
    expect(qs[0].query).toContain('Vox');
    expect(qs[0].query).toContain('latest');
    expect(qs[1].query).toContain('official');
  });
});

describe('evaluateForecastSufficiency (§2.2 post-vote contract)', () => {
  const fullCorpus = [
    { provider: 'bing-news', title: 'Coalition talks this week', ...recent() },
    { provider: 'openalex', title: 'Historical precedents of minority cabinets' },
    { provider: 'openalex', title: 'Coalition formation drivers' },
    { provider: 'brookings', title: 'Parliamentary investiture mechanisms' },
    { provider: 'worldbank-data', title: 'Election series' },
  ];

  it('met when all four sufficiency legs present', () => {
    const r = evaluateForecastSufficiency({ sources: fullCorpus });
    expect(r.met).toBe(true);
    expect(r.missing).toEqual([]);
  });

  it('market quote fills base_rate and series legs', () => {
    const s = fullCorpus.filter(x => !/Historical|series/i.test(x.title!));
    const r = evaluateForecastSufficiency({ sources: s, stats: { swarmMarkets: { markets: [{ q: 'x' }] } } });
    expect(r.missing).not.toContain('forecast_sufficiency:base_rate');
    expect(r.missing).not.toContain('forecast_sufficiency:series');
  });

  it('each missing leg emits its motif', () => {
    const r = evaluateForecastSufficiency({ sources: [] });
    expect(r.missing).toEqual([
      'forecast_sufficiency:news', 'forecast_sufficiency:base_rate',
      'forecast_sufficiency:drivers', 'forecast_sufficiency:series',
    ]);
  });

  it('stale news does not satisfy the news leg', () => {
    const s = [{ provider: 'bing-news', title: 'old', ...old }, ...fullCorpus.slice(1)];
    const r = evaluateForecastSufficiency({ sources: s });
    expect(r.missing).toContain('forecast_sufficiency:news');
  });
});

describe('domainShare', () => {
  it('reports in-domain fraction and out-of-domain providers', () => {
    const s = [{ provider: 'openalex' }, { provider: 'pubmed' }, { provider: 'bing-news' }, { provider: 'wanfang' }];
    const d = domainShare(s, 'politics');
    expect(d.inDomain).toBe(2);
    expect(d.outOfDomain.sort()).toEqual(['pubmed', 'wanfang']);
  });
});

describe('contract binds the forecast question, refill targets need-capable providers', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ec = require('../../../lib/agent/evidence-contract');

  it('a bare radar topic derives no critical need; its forecast question does', () => {
    const topic = 'journalist source protection national security reporting';
    const fq = "Will the United States Congress pass a federal shield law protecting journalists' sources by December 31, 2027?";
    expect(ec.evaluateCompositionContract({ question: topic, sources: [] }).applied).toBe(false);
    const bound = ec.evaluateCompositionContract({ question: `${fq} ${topic}`, sources: [] });
    expect(bound.applied).toBe(true);
    expect(bound.missing).toEqual(expect.arrayContaining(['need_unfilled:news', 'need_unfilled:official_or_series']));
  });

  it('routes each unmet need to providers of the matching class', () => {
    const news: string[] = ec.needRefillProviders(['need_unfilled:news']);
    expect(news.length).toBeGreaterThan(0);
    for (const p of news) expect(ec.providerClass(p)).toBe('news');
    const official: string[] = ec.needRefillProviders(['need_unfilled:official_or_series']);
    for (const p of official) expect(['official', 'series']).toContain(ec.providerClass(p));
    expect(ec.needRefillProviders(['need_unfilled:domain_majority'])).toEqual([]);
  });
});
