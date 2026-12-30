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

/** A refusal served as a normal page. Reading it as the document would put a false text behind a real title. */
export const isBlockPage = (text: string): boolean => text.length < 5000
  && /captcha|automated scraping|unusual traffic|are (?:you )?(?:a )?human|not a robot|enable javascript|access denied|checking your browser|request access for/i.test(text);

export function pageText(html: string): string {
  const $ = cheerio.load(html);
  $('script,style,noscript,nav,header,footer,aside,form,iframe').remove();
  const root = $('article').length ? $('article').first() : $('main').length ? $('main').first() : $('body');
  const parts = root.find('h1,h2,h3,p,li,blockquote,td,pre').toArray()
    .map(el => $(el).text().replace(/\s+/g, ' ').trim()).filter(t => t.length > 30);
  const text = [...new Set(parts)].join('\n\n');
  if (text.length >= 300) return text;
  // Older pages have no paragraphs, only blocks and line breaks.
  root.find('br').replaceWith('\n');
  root.find('div,tr,section').append('\n');
  const lines = root.text().split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(l => l.length > 30);
  const plain = [...new Set(lines)].join('\n');
  return plain.length > text.length ? plain : text;
}

/** The text, or why there is none. */
export async function openPage(url: string, fetcher: Fetch = fetch, hops = 1): Promise<{ text: string; reason: string }> {
  const none = (reason: string) => ({ text: '', reason });
  let target: URL;
  try { target = new URL(url); } catch { return none('bad address'); }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return none('bad address');
  const get = (u: string) => fetcher(u, { headers: { 'User-Agent': AGENT, Accept: 'text/html,application/xhtml+xml,text/plain', 'Accept-Language': 'eng, en;q=0.9' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  try {
    if (!robots.has(target.origin)) {
      robots.set(target.origin, get(`${target.origin}/robots.txt`)
        .then(async r => (r.ok ? disallowed(await r.text()) : r.status === 404 ? [] : ['/']), () => ['/']));
    }
    const path = target.pathname + target.search;
    if ((await robots.get(target.origin)!).some(rule => matches(path, rule))) return none('robots.txt');
    const res = await get(url);
    // The EU archive lists the parts of a document: the first one is the text, the others are annexes.
    if (res.status === 300 && hops > 0) {
      const first = (await res.text()).match(/href="([^"]+\/DOC_1)"/)?.[1];
      const next = first && new URL(first, url);
      return next && next.hostname === target.hostname ? openPage(next.href.replace(/^http:/, 'https:'), fetcher, hops - 1) : none('several parts, none readable');
    }
    if (res.status !== 200) return none(`HTTP ${res.status}`);
    const type = res.headers.get('content-type') ?? '';
    if (!/text\/(html|plain)|xhtml/.test(type)) return none(type || 'no type');
    if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) return none('too large');
    const body = (await res.text()).slice(0, MAX_BYTES);
    const text = /text\/plain/.test(type) ? body.trim() : pageText(body);
    if (isBlockPage(text)) return none('block page');
    return { text, reason: text ? 'read' : 'no text' };
  } catch (e) { return none((e as Error).name); }
}

export const readPage = async (url: string, fetcher: Fetch = fetch): Promise<string> => (await openPage(url, fetcher)).text;
