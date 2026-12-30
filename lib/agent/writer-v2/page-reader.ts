/**
 * Reads one public page, once, under our own name. No archive, no proxy
 * reader: a site that refuses (robots.txt, 401, 403, 429) is left alone.
 */
import * as cheerio from 'cheerio';

const AGENT = 'NomosXBot/1.0 (+https://nomosx.netlify.app)';
const MAX_BYTES = 3_000_000;
const TIMEOUT_MS = 15_000;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
const robots = new Map<string, Promise<string[]>>();

/** Disallow rules that apply to us: our own group if there is one, else "*". */
export function disallowed(txt: string): string[] {
  const groups: Array<{ agents: string[]; rules: string[] }> = [];
  let open = false;
  for (const raw of txt.split(/\r?\n/)) {
    const m = raw.replace(/#.*/, '').match(/^\s*(user-agent|disallow)\s*:\s*(.*?)\s*$/i);
    if (!m) continue;
    if (/user-agent/i.test(m[1])) {
      if (!open) groups.push({ agents: [], rules: [] });
      groups[groups.length - 1].agents.push(m[2].toLowerCase());
      open = true;
    } else {
      open = false;
      if (groups.length && m[2]) groups[groups.length - 1].rules.push(m[2]);
    }
  }
  const ours = groups.filter(g => g.agents.some(a => a && a !== '*' && 'nomosxbot'.startsWith(a)));
  return (ours.length ? ours : groups.filter(g => g.agents.includes('*'))).flatMap(g => g.rules);
}

const matches = (path: string, rule: string) =>
  new RegExp(`^${rule.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}`).test(path);

export function pageText(html: string): string {
  const $ = cheerio.load(html);
  $('script,style,noscript,nav,header,footer,aside,form,iframe').remove();
  const root = $('article').length ? $('article').first() : $('main').length ? $('main').first() : $('body');
  const parts = root.find('h1,h2,h3,p,li,blockquote,td').toArray()
    .map(el => $(el).text().replace(/\s+/g, ' ').trim()).filter(t => t.length > 30);
  return [...new Set(parts)].join('\n\n');
}

export async function readPage(url: string, fetcher: Fetch = fetch): Promise<string> {
  let target: URL;
  try { target = new URL(url); } catch { return ''; }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return '';
  const get = (u: string) => fetcher(u, { headers: { 'User-Agent': AGENT, Accept: 'text/html,text/plain' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  try {
    if (!robots.has(target.origin)) {
      robots.set(target.origin, get(`${target.origin}/robots.txt`)
        .then(async r => (r.ok ? disallowed(await r.text()) : r.status === 404 ? [] : ['/']), () => ['/']));
    }
    const path = target.pathname + target.search;
    if ((await robots.get(target.origin)!).some(rule => matches(path, rule))) return '';
    const res = await get(url);
    if (!res.ok || !/text\/(html|plain)/.test(res.headers.get('content-type') ?? '')) return '';
    if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) return '';
    return pageText((await res.text()).slice(0, MAX_BYTES));
  } catch { return ''; }
}
