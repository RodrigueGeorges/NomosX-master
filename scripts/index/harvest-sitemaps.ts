/**
 * Grey-literature harvester: institutional sitemaps → publication pages →
 * scholarly meta tags → NomosX index. Domains come from the existing feed
 * registry (560+ think tanks, IGOs, central banks, stats offices, agencies).
 *   --domains iea.org,bruegel.org   restrict; default = whole registry
 *   --since 2025-01-01              only pages whose lastmod is newer (when present)
 *   --max-pages 200                 publication pages fetched per domain
 *   --delay 1500                    ms between requests to the same host
 *   --dry-run
 * robots.txt is honoured; metadata + publisher description only.
 */
import { MEGA_FEEDS } from '../../lib/providers/feeds';
import { extractPageMeta, feedDomains, isPublicationUrl, parseSitemap, robotsAllows } from '../../lib/index/harvest';
import { upsertHarvested } from '../../lib/index/upsert';

const UA = 'NomosX-Index/1.0 (+research harvester; contact via site)';
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function text(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30_000), redirect: 'follow' });
    return r.ok ? await r.text() : null;
  } catch { return null; }
}

/**
 * robots.txt fetch with explicit outcome classification. RFC 9309: a missing
 * file (404) means no restrictions; a server error or refusal means the
 * crawler must NOT assume permission. We never treat a network/HTTP failure
 * as an empty (allow-all) robots file.
 */
export type RobotsOutcome =
  | { kind: 'ok'; text: string }
  | { kind: 'absent' }       // 404/410 — no restrictions
  | { kind: 'unavailable'; detail: string }; // 4xx/5xx/timeout/redirect failure — do not crawl

export async function fetchRobots(base: string): Promise<RobotsOutcome> {
  try {
    const r = await fetch(`${base}/robots.txt`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30_000), redirect: 'follow' });
    if (r.status === 404 || r.status === 410) return { kind: 'absent' };
    if (!r.ok) return { kind: 'unavailable', detail: `HTTP ${r.status}` };
    const body = await r.text();
    // A redirected HTML error page is not a robots file.
    if (!/user-agent|sitemap|disallow|allow/i.test(body.slice(0, 2000)) && /<html/i.test(body.slice(0, 500))) {
      return { kind: 'unavailable', detail: 'HTML page instead of robots.txt' };
    }
    return { kind: 'ok', text: body };
  } catch (err) {
    return { kind: 'unavailable', detail: err instanceof Error ? err.message : String(err) };
  }
}

async function main() {
  const only = arg('domains')?.split(',');
  const since = arg('since');
  const maxPages = Number(arg('max-pages') ?? 200);
  const delay = Number(arg('delay') ?? 1500);
  const dry = process.argv.includes('--dry-run');
  const domains = feedDomains(MEGA_FEEDS).filter(d => !only || only.includes(d.domain));
  console.log(`[sitemaps] ${domains.length} institutional domains`);
  let grand = 0;
  for (const d of domains) {
    const base = `https://${d.domain}`;
    const robotsOutcome = await fetchRobots(base);
    if (robotsOutcome.kind === 'unavailable') {
      console.warn(`[sitemaps] ${d.domain}: robots.txt unavailable (${robotsOutcome.detail}) — domain skipped, not crawled`);
      continue;
    }
    const robots = robotsOutcome.kind === 'ok' ? robotsOutcome.text : '';
    const declared = [...robots.matchAll(/^sitemap:\s*(\S+)/gim)].map(m => m[1]);
    const queue = declared.length ? declared : [`${base}/sitemap.xml`, `${base}/sitemap_index.xml`];
    const seenMaps = new Set<string>(); const pages: string[] = [];
    while (queue.length && seenMaps.size < 40 && pages.length < maxPages * 5) {
      const sm = queue.shift()!; if (seenMaps.has(sm)) continue; seenMaps.add(sm);
      const xml = await text(sm); if (!xml) continue;
      const { pages: p, children } = parseSitemap(xml);
      queue.push(...children);
      for (const pg of p) {
        if (since && pg.lastmod && pg.lastmod < since) continue;
        if (isPublicationUrl(pg.loc) && robotsAllows(robots, new URL(pg.loc).pathname)) pages.push(pg.loc);
      }
      await sleep(delay);
    }
    const docs = [];
    for (const url of pages.slice(0, maxPages)) {
      if (/\.pdf(\?|$)/i.test(url)) continue; // PDFs without a landing page: reader fetches on demand
      const html = await text(url); await sleep(delay);
      const doc = html ? extractPageMeta(html, url, d.provider, d.issuer) : null;
      if (doc) docs.push(doc);
    }
    if (!dry && docs.length) await upsertHarvested(docs, `sitemap:${d.domain}`);
    grand += docs.length;
    console.log(`[sitemaps] ${d.domain}: ${pages.length} publication URLs, ${docs.length} documents${dry ? ' (dry-run)' : ''}`);
  }
  console.log(`[sitemaps] done — ${grand} documents. Next: reembed-sources.ts (EMBEDDING_BACKEND=local).`);
}
main().catch(e => { console.error(e); process.exit(1); });
