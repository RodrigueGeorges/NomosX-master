import { parseOaiPage, oaiUrl, parseSitemap, isPublicationUrl, robotsAllows, extractPageMeta, feedDomains } from '@/lib/index/harvest';
import { CATALOGUE } from '@/lib/index/catalogue';
import { MEGA_FEEDS } from '@/lib/providers/feeds';

const OAI = `<?xml version="1.0"?><OAI-PMH><ListRecords>
<record><header><identifier>oai:econstor.eu:10419/123</identifier></header><metadata><oai_dc:dc xmlns:oai_dc="x" xmlns:dc="y">
<dc:title>Sovereign debt and growth</dc:title><dc:creator>Doe, J.</dc:creator><dc:description>We study debt.</dc:description>
<dc:date>2024-03-01</dc:date><dc:type>Working Paper</dc:type><dc:identifier>https://www.econstor.eu/handle/10419/123</dc:identifier>
<dc:identifier>https://doi.org/10.2139/ssrn.999.</dc:identifier><dc:identifier>https://www.econstor.eu/bitstream/10419/123/1/wp.pdf</dc:identifier><dc:subject>debt</dc:subject></oai_dc:dc></metadata></record>
<record><header status="deleted"><identifier>oai:x:gone</identifier></header></record>
<resumptionToken>tok123</resumptionToken></ListRecords></OAI-PMH>`;

describe('OAI-PMH', () => {
  it('parses Dublin Core, skips deleted, extracts DOI/pdf/type, returns token', () => {
    const { docs, resumptionToken, error } = parseOaiPage(OAI, 'econstor');
    expect(error).toBeNull();
    expect(resumptionToken).toBe('tok123');
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ id: 'oai:econstor:econstor.eu:10419/123', type: 'report', year: 2024, doi: '10.2139/ssrn.999', pdfUrl: expect.stringMatching(/wp\.pdf$/), url: 'https://www.econstor.eu/handle/10419/123', authors: ['Doe, J.'] });
  });
  it('noRecordsMatch is an empty window, other errors surface', () => {
    expect(parseOaiPage('<OAI-PMH><error code="noRecordsMatch">none</error></OAI-PMH>', 'x').error).toBeNull();
    expect(parseOaiPage('<OAI-PMH><error code="badArgument">bad</error></OAI-PMH>', 'x').error).toMatch(/badArgument/);
  });
  it('builds incremental and resumption URLs', () => {
    expect(oaiUrl('https://h/oai', { from: '2026-01-01', set: 'econ' })).toBe('https://h/oai?verb=ListRecords&metadataPrefix=oai_dc&from=2026-01-01&set=econ');
    expect(oaiUrl('https://h/oai', { token: 'a b' })).toBe('https://h/oai?verb=ListRecords&resumptionToken=a+b');
  });
});

describe('sitemaps + pages', () => {
  it('parses index and urlset', () => {
    expect(parseSitemap('<sitemapindex><sitemap><loc>https://a/s1.xml</loc></sitemap></sitemapindex>').children).toEqual(['https://a/s1.xml']);
    expect(parseSitemap('<urlset><url><loc>https://a/p</loc><lastmod>2026-01-02</lastmod></url></urlset>').pages).toEqual([{ loc: 'https://a/p', lastmod: '2026-01-02' }]);
  });
  it('keeps publication URLs only', () => {
    expect(isPublicationUrl('https://www.bruegel.org/policy-brief/x')).toBe(true);
    expect(isPublicationUrl('https://www.bruegel.org/publications/working-papers/x')).toBe(true);
    expect(isPublicationUrl('https://iea.org/reports/world-energy-outlook-2026')).toBe(true);
    expect(isPublicationUrl('https://ecfr.eu/article/how-europeans-can-help-syrias-transition/')).toBe(true); // ecfr publishes analysis under /article/
    expect(isPublicationUrl('https://x.org/events/conf')).toBe(false);
    expect(isPublicationUrl('https://x.org/research/tag/china/')).toBe(false);
    expect(isPublicationUrl('https://x.org/files/report.pdf')).toBe(true);
  });
  it('does not collapse wildcard patterns into a site-wide block (real bruegel.org robots)', () => {
    // Regression: stripping at the first `*` turned `/*/media/oembed` into `/`,
    // which matched every path and made the whole domain unreachable.
    const fs = require('node:fs');
    const robots = fs.readFileSync(require('node:path').join(__dirname, '../../fixtures/index/bruegel-robots.txt'), 'utf8');
    expect(robots).toContain('/*/media/oembed');
    expect(robotsAllows(robots, '/policy-brief/some-analysis')).toBe(true);
    expect(robotsAllows(robots, '/working-paper/some-paper')).toBe(true);
    expect(robotsAllows(robots, '/core/install.php')).toBe(false);
    expect(robotsAllows(robots, '/search/x')).toBe(false); // Disallow: /search/ is a prefix rule
    expect(robotsAllows(robots, '/en/media/oembed')).toBe(false); // /*/media/oembed is a glob, not a prefix
    expect(robotsAllows(robots, '/media/oembed')).toBe(false);
  });
  it('honours robots.txt (longest rule wins)', () => {
    const r = 'User-agent: *\nDisallow: /publications/private\nAllow: /publications/private/ok\n\nUser-agent: badbot\nDisallow: /';
    expect(robotsAllows(r, '/publications/x')).toBe(true);
    expect(robotsAllows(r, '/publications/private/x')).toBe(false);
    expect(robotsAllows(r, '/publications/private/ok/y')).toBe(true);
  });
  it('extracts scholarly meta tags', () => {
    const html = `<html lang="en"><head><meta name="citation_title" content="Energy security in Europe"><meta name="citation_author" content="A. Smith">
      <meta name="citation_publication_date" content="2026/05/04"><meta name="citation_pdf_url" content="https://t.org/r.pdf"><meta name="description" content="Gas storage and LNG."><meta property="og:site_name" content="Think T"><link rel="canonical" href="https://t.org/reports/energy"></head></html>`;
    const d = extractPageMeta(html, 'https://t.org/reports/energy?utm=1', 'tt', null)!;
    expect(d).toMatchObject({ title: 'Energy security in Europe', year: 2026, pdfUrl: 'https://t.org/r.pdf', abstract: 'Gas storage and LNG.', issuer: 'Think T', url: 'https://t.org/reports/energy', authors: ['A. Smith'], language: 'en' });
    expect(extractPageMeta('<html><title>x</title></html>', 'u', 'p', null)).toBeNull();
  });
  it('derives institutional domains from the real feed registry (press excluded)', () => {
    const domains = feedDomains(MEGA_FEEDS);
    expect(domains.length).toBeGreaterThan(150);
    expect(domains.some(d => d.domain === 'ecfr.eu')).toBe(true);
    expect(domains.every(d => !d.domain.includes('news.google'))).toBe(true);
  });
});

describe('catalogue', () => {
  it('never wires a source whose licence forbids commercial use', () => {
    expect(CATALOGUE.filter(c => !c.commercialOk && c.status !== 'excluded')).toEqual([]);
  });
});
