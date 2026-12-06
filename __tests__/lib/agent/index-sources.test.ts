import { mapThesesFr, mapOpenAireProject, parseReDIF, redifToDoc, archiveUrl, dirListing, parseTsv, parlamintSpeeches } from '@/lib/index/sources';
import { thesesPolicy, thesesQuery } from '../../../scripts/index/ingest-theses-fr';
import realThesesPage from '../../fixtures/index/theses-fr-search.json';
import { keepProject } from '../../../scripts/index/ingest-openaire-projects';
import { CATALOGUE, OAI_ENDPOINTS } from '@/lib/index/catalogue';

describe('theses.fr', () => {
  it('preserves the DOI and French defence date from an actual ABES search response', () => {
    expect(mapThesesFr(realThesesPage.theses[0])).toMatchObject({
      id: 'theses-fr:2026UPASF064', publishedDate: '2026-11-27',
      doi: '10.70675/4f67bfb4z08f0z48cdzb3feza193b806066e', abstract: null,
    });
  });
  it('honours ABES exclusions and delays for pages and record URLs', () => {
    const p = thesesPolicy('User-agent: *\nCrawl-delay: 7\nDisallow:/2025INAL0013\nDisallow: /api/private*');
    expect(p.delay).toBe(7000);
    expect(p.allows('/2025INAL0013')).toBe(false);
    expect(p.allows('/api/private?q=x')).toBe(false);
    expect(p.allows('/api/v1/theses/recherche/')).toBe(true);
  });
  it('maps a hit with FR abstract, authors, establishment, discipline', () => {
    const d = mapThesesFr({ id: '2021PA01E012', titrePrincipal: "La dette souveraine", resumes: { fr: 'Nous étudions la dette.', en: 'We study debt.' }, dateSoutenance: '2021-06-30', auteurs: [{ nom: 'Martin', prenom: 'Léa' }], etabSoutenanceN: 'Université Paris 1', discipline: 'Sciences économiques', status: 'soutenue' })!;
    expect(d).toMatchObject({ id: 'theses-fr:2021PA01E012', type: 'thesis', abstract: 'Nous étudions la dette.', year: 2021, authors: ['Léa Martin'], issuer: 'Université Paris 1', url: 'https://theses.fr/2021PA01E012' });
    expect(d.topics).toContain('Sciences économiques');
    expect(mapThesesFr({ id: 'x' })).toBeNull();
  });
  it('builds a Lucene query restricted to defended theses', () => {
    expect(thesesQuery('dette', '2015-01-01')).toBe('(dette) AND status:(soutenue) AND dateSoutenance:([2015-01-01 TO *])');
  });
});

describe('OpenAIRE projects', () => {
  const p = { id: 'corda__h2020::123', code: '123', acronym: 'GREENFIN', title: 'Green finance transitions', summary: 'We model climate risk.', startDate: '2021-01-01', endDate: '2025-12-31', fundings: [{ shortName: 'EC', name: 'European Commission', fundingStream: { description: 'Horizon 2020' } }], granted: { currency: 'EUR', fundedAmount: 2500000 }, keywords: 'climate; finance' };
  it('maps funder, programme, amount and period into a foresight-ready record', () => {
    const d = mapOpenAireProject(p)!;
    expect(d.title).toBe('[EC · Horizon 2020] GREENFIN — Green finance transitions');
    expect(d.abstract).toMatch(/2,500,000 EUR.*2021-01-01 → 2025-12-31/);
    expect(d).toMatchObject({ type: 'project', issuer: 'EC', year: 2021, topics: ['climate', 'finance'] });
  });
  it('filters by funder and end date', () => {
    expect(keepProject(p, '2024-01-01', ['EC'])).toBe(true);
    expect(keepProject(p, '2026-06-01', undefined)).toBe(false);
    expect(keepProject(p, undefined, ['NSF'])).toBe(false);
  });
});

describe('RePEc ReDIF', () => {
  const rdf = `Template-Type: ReDIF-Paper 1.0
Author-Name: Daniel Rais
Author-Name: Peter Lawater
Title: Phases of Imitation and Innovation in a North-South
 Endogenous Growth Model
Abstract: We develop a model. Results: imitation dominates
early phases.
Creation-Date: 1996-07
Classification-JEL: O31, F43
Keywords: growth; imitation
File-URL: https://x.org/wp/9602.pdf
File-Format: Application/pdf
Handle: RePEc:aaa:wpaper:9602

Template-Type: ReDIF-Series 1.0
Name: Working Papers
Handle: RePEc:aaa:wpaper
`;
  it('parses templates with continuation lines and keeps colon text inside abstracts', () => {
    const t = parseReDIF(rdf);
    expect(t).toHaveLength(2);
    expect(t[0]['title'][0]).toBe('Phases of Imitation and Innovation in a North-South Endogenous Growth Model');
    expect(t[0]['abstract'][0]).toBe('We develop a model. Results: imitation dominates early phases.');
  });
  it('maps papers (not series) with JEL topics and pdf', () => {
    const [paper, series] = parseReDIF(rdf);
    expect(redifToDoc(series, 'X')).toBeNull();
    expect(redifToDoc(paper, 'NBER')).toMatchObject({ id: 'repec:aaa:wpaper:9602', type: 'report', year: 1996, pdfUrl: 'https://x.org/wp/9602.pdf', authors: ['Daniel Rais', 'Peter Lawater'], issuer: 'NBER' });
    expect(redifToDoc(paper, null)!.topics).toEqual(['JEL:O31', 'JEL:F43', 'growth', 'imitation']);
  });
  it('resolves archive URLs and directory listings', () => {
    expect(archiveUrl(parseReDIF('Template-Type: ReDIF-Archive 1.0\nHandle: RePEc:nbr\nName: NBER\nURL: https://data.nber.org/RePEc/nbr')[0])).toEqual({ handle: 'RePEc:nbr', url: 'https://data.nber.org/RePEc/nbr/', name: 'NBER' });
    const l = dirListing('<a href="../">up</a><a href="nberwo/">nberwo/</a><a href="nbrarch.rdf">a</a><a href="https://evil/">x</a><a href="?C=N">s</a>', 'https://d/RePEc/nbr/');
    expect(l).toEqual({ dirs: ['https://d/RePEc/nbr/nberwo/'], rdfs: ['https://d/RePEc/nbr/nbrarch.rdf'] });
  });
});

describe('ParlaMint', () => {
  it('joins speeches with meta, drops chair and short speeches, tags party/status', () => {
    const long = Array(450).fill('word').join(' ');
    const txt = `s1\t${long}\ns2\tToo short.\ns3\t${long}\n`;
    const meta = parseTsv('Text_ID\tID\tTitle\tDate\tSpeaker_role\tSpeaker_minister\tSpeaker_party_name\tParty_status\tSpeaker_name\tLang\nd\ts1\tSéance\t2023-03-01\tRegular\tMinister\tRenaissance\tCoalition\tBruno Le Maire\tfr\nd\ts2\tSéance\t2023-03-01\tRegular\t-\tLR\tOpposition\tX\tfr\nd\ts3\tSéance\t2023-03-01\tChairperson\t-\t-\t-\tPrésident\tfr\n');
    const out = parlamintSpeeches(txt, meta, 'FR');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 'parlamint:s1', type: 'speech', year: 2023, authors: ['Bruno Le Maire'], issuer: 'Parliament FR' });
    expect(out[0].title).toBe('Bruno Le Maire (Renaissance) — Minister — Séance');
    expect(out[0].topics).toEqual(['country:FR', 'party:Renaissance', 'status:Coalition']);
  });
});

describe('catalogue coherence', () => {
  it('every OAI endpoint provider is unique', () => {
    const ids = OAI_ENDPOINTS.map(e => e.provider);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('wired entries all name an ingester or a protocol path', () => {
    for (const c of CATALOGUE.filter(c => c.status === 'wired')) expect(c.access === 'oai' || /scripts\/index|OpenAlex/.test(c.note ?? '')).toBe(true);
  });
});
