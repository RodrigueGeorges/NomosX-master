import type { Http } from './open-sources';

const AGENT = 'NomosXBot/1.0 (+https://nomosx.netlify.app)';
const TIMEOUT_MS = 12_000;

async function ask(url: string, init: RequestInit, timeout = TIMEOUT_MS): Promise<Response> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}
const json = async (url: string, init: RequestInit, timeout?: number): Promise<any> => (await ask(url, init, timeout)).json();
export const http: Http = {
  text: async url => (await ask(url, { headers: { 'User-Agent': AGENT, Accept: 'application/rss+xml, application/xml, text/csv, text/plain, */*;q=0.5' } }, 30_000)).text(),
  get: (url, timeout) => json(url, { headers: { 'User-Agent': AGENT, Accept: 'application/json' } }, timeout),
  post: (url, body, type = 'json') => json(url, {
    method: 'POST',
    headers: { 'User-Agent': AGENT, Accept: 'application/json, application/sparql-results+json', 'Content-Type': type === 'json' ? 'application/json' : 'application/x-www-form-urlencoded' },
    body: type === 'json' ? JSON.stringify(body) : new URLSearchParams(body as Record<string, string>).toString(),
  }),
};
