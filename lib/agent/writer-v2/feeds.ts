/**
 * Institutes and international bodies through their own RSS feeds, taken from
 * the registries of the first engine. Direct feeds only: no Google News relay,
 * no paywalled magazine. A feed holds the latest posts, not the archive.
 */
import Parser from 'rss-parser';
import type { WebPage } from './types';

type Feed = [publisher: string, url: string];
const INSTITUTES: Feed[] = [
  ['CSIS', 'https://www.csis.org/rss.xml'],
  ['International Crisis Group', 'https://www.crisisgroup.org/rss.xml'],
  ['Atlantic Council', 'https://www.atlanticcouncil.org/feed/'],
  ['Stimson Center', 'https://www.stimson.org/feed/'],
  ['German Marshall Fund', 'https://www.gmfus.org/rss.xml'],
  ['Clingendael', 'https://www.clingendael.org/rss.xml'],
  ['IFRI', 'https://www.ifri.org/fr/rss.xml'],
  ['Bruegel', 'https://www.bruegel.org/rss.xml'],
  ['FIIA', 'https://www.fiia.fi/en/feed'],
  ['Real Instituto Elcano', 'https://www.realinstitutoelcano.org/en/feed/'],
  ['HCSS', 'https://hcss.nl/feed/'],
  ['Europeum', 'https://europeum.org/en/feed/'],
  ['Fondapol', 'https://www.fondapol.org/feed/'],
  ['France Stratégie', 'https://www.strategie.gouv.fr/rss.xml'],
  ['Resolution Foundation', 'https://www.resolutionfoundation.org/feed/'],
  ['Quincy Institute', 'https://quincyinst.org/feed/'],
  ['Heritage Foundation', 'https://www.heritage.org/rss'],
  ['Hoover Institution', 'https://www.hoover.org/feed'],
  ['American Enterprise Institute', 'https://www.aei.org/feed/'],
  ['ITIF', 'https://itif.org/feed/'],
  ['Pew Research Center', 'https://www.pewresearch.org/feed/'],
  ['Freedom House', 'https://freedomhouse.org/rss.xml'],
  ['Lowy Institute', 'https://www.lowyinstitute.org/the-interpreter/rss'],
  ['ASPI', 'https://www.aspistrategist.org.au/feed/'],
  ['ISS Africa', 'https://issafrica.org/rss.xml'],
  ['SAIIA', 'https://saiia.org.za/feed/'],
  ['VoxEU / CEPR', 'https://voxeu.org/rss.xml'],
  ['Carbon Brief', 'https://www.carbonbrief.org/feed/'],
];
const OFFICIAL: Feed[] = [
  ['United Nations press', 'https://press.un.org/en/rss.xml'],
  ['World Trade Organization', 'https://www.wto.org/english/news_e/news_e.rss'],
  ['UN Environment Programme', 'https://www.unep.org/rss.xml'],
  ['World Health Organization', 'https://www.who.int/rss-feeds/news-english.xml'],
  ['European Commission', 'https://ec.europa.eu/commission/presscorner/api/rss?language=en'],
  ['African Development Bank', 'https://www.afdb.org/en/rss.xml'],
];
/** They document events and defend a cause: read, but never the only support of an argument. */
const ADVOCACY: Feed[] = [
  ['Human Rights Watch', 'https://www.hrw.org/en/rss/news'],
  ['Amnesty International', 'https://www.amnesty.org/en/feed/'],
];
export const FEEDS: Array<[...Feed, type: string]> = [
  ...INSTITUTES.map(([p, u]): [string, string, string] => [p, u, 'research institute']),
  ...OFFICIAL.map(([p, u]): [string, string, string] => [p, u, 'official document']),
  ...ADVOCACY.map(([p, u]): [string, string, string] => [p, u, 'advocacy group']),
];

export async function readFeed(xml: string, publisher: string, type: string): Promise<WebPage[]> {
  const feed = await new Parser().parseString(xml);
  return (feed.items ?? []).filter(i => i.title && /^https?:/.test(i.link ?? '')).map(i => ({
    title: String(i.title).trim(), url: i.link!.trim(), text: '', publisher, type,
    // Used to choose, never read as the document.
    hint: String(i.contentSnippet ?? '').replace(/\s+/g, ' ').slice(0, 600),
    date: i.isoDate?.slice(0, 10),
  }));
}
