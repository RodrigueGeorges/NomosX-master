/**
 * NomosX News RSS Search Providers
 *
 * Queryable, keyless news search over public RSS endpoints:
 * 1. Google News RSS — news.google.com/rss/search?q=… (largest free news index)
 * 2. Bing News RSS — bing.com/news/search?q=…&format=RSS (direct publisher URLs)
 *
 * Both are free public endpoints — no API key, no quota contract.
 * They fill the news floor when paid providers (newsapi/tavily/exa/linkup)
 * are dead and GDELT is rate-limited (canary-5/6/7: 100%-academic corpus
 * on current-event forecasts → legitimate thesis_insufficient refusals).
 */

import { fetchFromProvider } from '../http-client';

interface ScoutNewsResult {
  id: string;
  provider: string;
  type: string;
  title: string;
  abstract: string | null;
  url: string | null;
  pdfUrl: string;
  year: number;
  authors: string[];
  citationCount: number;
  oaStatus: string;
  documentType: string;
  publishedDate: string | null;
  doi: string | null;
  topics: string[];
  jelCodes: string[];
  institutions: { name: string }[];
  raw: any;
}

function cleanText(text: string): string {
  return text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function makeId(provider: string, raw: string): string {
  const slug = raw.replace(/[^a-z0-9]/gi, '-').slice(0, 60).toLowerCase();
  return `${provider}:${slug}`;
}

interface RSSItem {
  title: string;
  link: string;
  description: string;
  pubDate: string;
  source: string;
}

/** Lightweight RSS 2.0 / Atom item extraction (no external dependency). */
function parseRSSItems(xml: string, maxItems: number): RSSItem[] {
  const items: RSSItem[] = [];
  const itemRegex = /<(?:item|entry)>([\s\S]*?)<\/(?:item|entry)>/gi;
  let match;
  while ((match = itemRegex.exec(xml)) !== null && items.length < maxItems) {
    const item = match[1];
    const title = item.match(/<title[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1]?.trim() || '';
    const link = item.match(/<link[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/link>/i)?.[1]?.trim()
      || item.match(/<link[^>]*href="([^"]+)"/i)?.[1]?.trim() || '';
    const description = item.match(/<description[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i)?.[1]?.trim()
      || item.match(/<summary[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/summary>/i)?.[1]?.trim() || '';
    const pubDate = item.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1]?.trim()
      || item.match(/<published[^>]*>([\s\S]*?)<\/published>/i)?.[1]?.trim()
      || item.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i)?.[1]?.trim() || '';
    // Google News / Bing embed the publisher in <source> or append "- Name" to the title
    const source = item.match(/<source[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/source>/i)?.[1]?.trim() || '';
    if (title) items.push({ title, link, description, pubDate, source });
  }
  return items;
}

function toResult(item: RSSItem, provider: string, fallbackSource: string): ScoutNewsResult {
  // Google News titles are "Headline - Publisher"; split for a clean title + real source
  let title = item.title;
  let source = item.source || fallbackSource;
  const dashIdx = title.lastIndexOf(' - ');
  if (provider === 'google-news' && dashIdx > 20) {
    source = title.slice(dashIdx + 3).trim() || source;
    title = title.slice(0, dashIdx).trim();
  }
  const year = item.pubDate ? new Date(item.pubDate).getFullYear() : new Date().getFullYear();
  return {
    id: makeId(provider, item.link || item.title),
    provider,
    type: 'news',
    title: cleanText(title).slice(0, 500),
    abstract: cleanText(item.description).slice(0, 2000) || null,
    url: item.link || null,
    pdfUrl: '',
    year: Number.isFinite(year) ? year : new Date().getFullYear(),
    authors: [source],
    citationCount: 0,
    oaStatus: 'open',
    documentType: 'article',
    publishedDate: item.pubDate || null,
    doi: null,
    topics: ['news', 'wire'],
    jelCodes: [],
    institutions: [{ name: source }],
    raw: { source, via: provider },
  };
}

/**
 * Google News RSS search — the largest free news index.
 * Covers ~4,500 English-language sources; results are Google redirect URLs
 * (headline + snippet is the evidence; the reader cannot resolve the redirect).
 */
export async function searchGoogleNews(query: string, limit = 25): Promise<ScoutNewsResult[]> {
  try {
    const cleanQuery = query.trim();
    if (!cleanQuery || cleanQuery.length < 5) return [];
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(cleanQuery)}&hl=en-US&gl=US&ceid=US:en`;
    const xml: string = await fetchFromProvider('google-news', url, {
      timeout: 10000,
      retries: 1,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NomosX Research Bot/1.0)',
        'Accept': 'application/rss+xml, application/xml, text/xml',
      },
      responseType: 'text',
    });
    if (!xml) return [];
    const results = parseRSSItems(xml, limit).map(i => toResult(i, 'google-news', 'Google News'));
    if (results.length > 0) console.log(`[SCOUT/GoogleNews] Found ${results.length} articles`);
    return results;
  } catch (err: any) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return [];
    console.warn(`[SCOUT/GoogleNews] Error: ${err.message?.slice(0, 100)}`);
    return [];
  }
}

/**
 * Bing News RSS search — keyless, returns direct publisher URLs (reader-fetchable).
 * Same endpoint SearXNG's bing_news engine uses server-side.
 */
export async function searchBingNews(query: string, limit = 25): Promise<ScoutNewsResult[]> {
  try {
    const cleanQuery = query.trim();
    if (!cleanQuery || cleanQuery.length < 5) return [];
    const url = `https://www.bing.com/news/search?q=${encodeURIComponent(cleanQuery)}&format=RSS&setmkt=en-US&setlang=en`;
    const xml: string = await fetchFromProvider('bing-news', url, {
      timeout: 10000,
      retries: 1,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NomosX Research Bot/1.0)',
        'Accept': 'application/rss+xml, application/xml, text/xml',
      },
      responseType: 'text',
    });
    if (!xml) return [];
    const results = parseRSSItems(xml, limit).map(i => toResult(i, 'bing-news', 'Bing News'));
    if (results.length > 0) console.log(`[SCOUT/BingNews] Found ${results.length} articles`);
    return results;
  } catch (err: any) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return [];
    console.warn(`[SCOUT/BingNews] Error: ${err.message?.slice(0, 100)}`);
    return [];
  }
}
