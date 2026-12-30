import type { Http } from './open-sources';

const AGENT = 'NomosXBot/1.0 (+https://nomosx.netlify.app)';
const TIMEOUT_MS = 12_000;

async function json(url: string, init: RequestInit): Promise<any> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
export const http: Http = {
  get: url => json(url, { headers: { 'User-Agent': AGENT, Accept: 'application/json' } }),
  post: (url, body, type = 'json') => json(url, {
    method: 'POST',
    headers: { 'User-Agent': AGENT, Accept: 'application/json, application/sparql-results+json', 'Content-Type': type === 'json' ? 'application/json' : 'application/x-www-form-urlencoded' },
    body: type === 'json' ? JSON.stringify(body) : new URLSearchParams(body as Record<string, string>).toString(),
  }),
};
