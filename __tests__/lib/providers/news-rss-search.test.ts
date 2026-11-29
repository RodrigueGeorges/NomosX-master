import { condenseNewsQuery, unwrapBingLink } from '../../../lib/providers/news-rss-search';

describe('news-rss-search', () => {
  it('condenses a forecast question to headline vocabulary', () => {
    expect(condenseNewsQuery('Will Vox hold at least one ministry in the Spanish Council of Ministers by 2027-03-31?'))
      .toBe('Vox ministry Spanish Council Ministers');
    expect(condenseNewsQuery('How do current US AI policy frameworks interact with industry self-regulation?', 4))
      .toBe('US AI policy frameworks');
  });

  it('keeps acronyms, drops dates, stopwords and duplicates', () => {
    expect(condenseNewsQuery('Will the EU and the EU Council ban AI by 2028?')).toBe('EU Council ban AI');
  });

  it('unwraps the Bing apiclick redirect to the publisher URL', () => {
    const wrapped = 'http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=abc&amp;url=https%3a%2f%2fwww.rfi.fr%2fen%2fspain-election&amp;c=1&amp;mkt=en-us';
    expect(unwrapBingLink(wrapped)).toBe('https://www.rfi.fr/en/spain-election');
    expect(unwrapBingLink('https://example.org/a')).toBe('https://example.org/a');
  });
});
