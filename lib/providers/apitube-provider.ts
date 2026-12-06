/**
 * APITube Provider — Real-time news API with entity extraction & sentiment.
 * Free tier: full enriched schema, no credit card required.
 * 500K+ sources, 59 languages, 177+ countries.
 * Each article enriched with entities, sentiment, categories, source authority.
 */

import { fetchFromProvider } from '../http-client';
import { paidScoutAllowed } from '../free-run';
import { condenseNewsQuery, entityNewsQuery } from './news-rss-search';

const APITUBE_API_KEY = process.env.APITUBE_API_KEY || "";
const APITUBE_ENDPOINT = "https://api.apitube.io/v1/news/everything";

// Free-tier quota is the binding constraint, not req/s: every request costs
// a credit and the scout fans out dozens of query variations per sweep.
// Prod 2026-11-29 (canary-9): the fan-out burned the quota → 429s →
// Retry-After waits × retries → every call exceeded the 90s deadline →
// blacklisted, zero articles delivered. Cap calls per rolling hour so a few
// early queries get coverage instead of all queries dying on quota.
const APITUBE_MAX_CALLS_PER_HOUR = 8;
const apitubeCallTimestamps: number[] = [];

export interface APITubeSearchOptions {
  /** The query is already a hand-built APITube boolean expression
   *  (OR / quoted phrases): send it verbatim. condenseNewsQuery strips
   *  operators and quotes, which turns "war OR sanctions OR …" into an
   *  AND of every term (audit 2026-12-01, P0-1: radar geopolitics
   *  fallback recalled ~nothing). The entity-set retry is skipped too. */
  raw?: boolean;
}

export async function searchAPITube(query: string, limit = 20, opts: APITubeSearchOptions = {}): Promise<any[]> {
  if (!paidScoutAllowed() || !APITUBE_API_KEY) {
    console.log(`[SCOUT] APITube: skipped (${!paidScoutAllowed() ? 'FREE RUN' : 'no APITUBE_API_KEY'})`);
    return [];
  }
  const now = Date.now();
  while (apitubeCallTimestamps.length && now - apitubeCallTimestamps[0] > 3_600_000) apitubeCallTimestamps.shift();
  if (apitubeCallTimestamps.length >= APITUBE_MAX_CALLS_PER_HOUR) return [];
  apitubeCallTimestamps.push(now);

  try {
    // /v1/news/everything — boolean query syntax, results envelope,
    // per_page capped by plan (Free=10). 1 point per request.
    // Long NL queries AND every term → 0 hits: keep 6 content words.
    // NOW-3DAYS was too tight for specific topics (0 arts on live queries)
    // — 30 days still keeps coverage contemporary while recall survives.
    const params = new URLSearchParams({
      query: opts.raw ? query : (condenseNewsQuery(query) || query),
      per_page: String(Math.min(limit, 10)),
      'language.code': 'en',
      'published_at.start': 'NOW-30DAYS',
      'sort.by': 'published_at',
    });

    // retries:0 — a 429 here is quota exhaustion, not a transient blip:
    // retrying burns Retry-After waits up to the 90s call deadline and the
    // breaker learns nothing. Fail fast, let the breaker trip and shed.
    let data: any = await fetchFromProvider('apitube', `${APITUBE_ENDPOINT}?${params}`, { timeout: 15000, retries: 0, headers: { 'X-API-Key': APITUBE_API_KEY, 'Accept': 'application/json' } });
    if (!data) {
      console.warn(`[SCOUT/APITube] Request failed`);
      return [];
    }
    let articles = data?.articles || data?.data || data?.results || [];

    // Empty on the condensed phrasing → ONE entity-set retry ("Spain November
    // 2026" style). A wasted second credit beats a wasted first one — same
    // relaxation ladder as bing-news (canary-10: full formulations starved).
    if (!opts.raw && Array.isArray(articles) && articles.length === 0) {
      const entityQ = entityNewsQuery(query);
      if (entityQ.length >= 4 && entityQ !== params.get('query')) {
        while (apitubeCallTimestamps.length && Date.now() - apitubeCallTimestamps[0] > 3_600_000) apitubeCallTimestamps.shift();
        if (apitubeCallTimestamps.length < APITUBE_MAX_CALLS_PER_HOUR) {
          apitubeCallTimestamps.push(Date.now());
          params.set('query', entityQ);
          const retry = await fetchFromProvider('apitube', `${APITUBE_ENDPOINT}?${params}`, { timeout: 15000, retries: 0, headers: { 'X-API-Key': APITUBE_API_KEY, 'Accept': 'application/json' } }).catch(() => null);
          const retryArticles = retry?.articles || retry?.data || retry?.results || [];
          if (Array.isArray(retryArticles) && retryArticles.length > 0) articles = retryArticles;
        }
      }
    }

    if (!Array.isArray(articles)) {
      console.warn('[SCOUT/APITube] unexpected response format');
      return [];
    }

    // Fields arrive untyped from the wire — coerce so downstream cleanText
    // never sees a non-string (prod 2026-11-28: text.replace crash killed
    // the whole sweep channel).
    const str = (v: any): string => (typeof v === 'string' && v.trim() ? v : '');
    return articles.slice(0, limit).map((item: any, idx: number) => {
      const url = str(item.href) || str(item.url) || str(item.link);
      const slug = url.replace(/[^a-z0-9]/gi, '-').slice(0, 50).toLowerCase();

      const publishedDate = item.published_at || item.publishedAt || item.date || null;
      let year = new Date().getFullYear();
      if (publishedDate) {
        const parsed = new Date(publishedDate);
        if (!isNaN(parsed.getTime())) year = parsed.getFullYear();
      }

      // Extract entities for richer metadata
      const entities = item.entities || [];
      const entityNames = Array.isArray(entities)
        ? entities.map((e: any) => e.name || e.text || '').filter(Boolean)
        : [];

      // Extract authors
      const authors: Array<{ name: string }> = [];
      if (item.author) {
        if (typeof item.author === 'string') {
          authors.push({ name: item.author });
        } else if (item.author.name) {
          authors.push({ name: item.author.name });
        }
      }

      const institutions: string[] = [];
      const srcName = typeof item.source === 'object' && item.source !== null
        ? (item.source.name || item.source.domain || '')
        : (item.source || item.publisher || '');
      if (srcName) institutions.push(srcName);

      // Build abstract from summary or content
      const abstract = str(item.summary) || str(item.body?.slice(0, 500)) || str(item.description) || str(item.content?.slice(0, 500)) || null;

      return {
        id: `apitube:${slug || idx}`,
        provider: 'apitube',
        type: 'news-article',
        title: str(item.title) || str(item.headline) || 'Untitled',
        abstract,
        url,
        year,
        publishedDate,
        authors,
        institutions,
        citationCount: null,
        qualityScore: 40,
        oaStatus: 'open',
        hasFullText: !!(item.content && item.content.length > 500),
        contentLength: item.content?.length || item.summary?.length || 0,
        doi: null,
        topics: item.categories || [],
        entities: entityNames,
        sentiment: item.sentiment || null,
        raw: item,
      };
    });
  } catch (err: any) {
    console.warn(`[SCOUT/APITube] Error: ${err.message}`);
    return [];
  }
}
