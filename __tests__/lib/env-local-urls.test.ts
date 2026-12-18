/**
 * env-local URL hygiene (user directive 2026-12-18): everything runs local
 * except model/data provider APIs. No service URL outside localhost may
 * appear in .env.local — Railway is banned, cloud services are banned.
 * This test reads the REAL .env.local and fails on any violation, so an
 * operator cannot reintroduce a remote service without CI going red.
 */
import fs from 'fs';
import path from 'path';

/** External hosts allowed: model-provider APIs and data-source APIs the
 *  pipeline inherently queries (they are not NomosX services). */
const ALLOWED_EXTERNAL_HOSTS = new Set([
  // model providers
  'api.deepseek.com', 'api.moonshot.ai', 'api.z.ai', 'openrouter.ai',
  'integrate.api.nvidia.com', 'generativelanguage.googleapis.com',
  'api.cohere.ai', 'api.openai.com', 'api.minimax.io', 'api.minimaxi.com',
  // data-source APIs (retrieval providers, not services)
  'api.openalex.org', 'export.arxiv.org', 'eutils.ncbi.nlm.nih.gov',
  'www.ncbi.nlm.nih.gov', 'api.semanticscholar.org', 'api.crossref.org',
  'api.metaculus.com', 'gamma-api.polymarket.com',
]);

function isLocalhost(host: string): boolean {
  return ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(host);
}

describe('.env.local — no non-local service URLs', () => {
  const envPath = path.join(__dirname, '..', '..', '.env.local');
  const lines = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8').split('\n') : [];

  it('every URL value is localhost or a whitelisted provider/data API', () => {
    const violations: string[] = [];
    for (const line of lines) {
      const m = line.match(/^([A-Z0-9_]*(URL|ENDPOINT|BASE)[A-Z0-9_]*)=\s*(\S+)/);
      if (!m) continue;
      const [, key, , raw] = m;
      // strip inline comments and quotes
      const val = raw.replace(/\s+#.*$/, '').replace(/^["']|["']$/g, '');
      if (!/^https?:\/\//.test(val) && !/^(postgres|postgresql|rediss?):\/\//.test(val)) continue;
      let host = '';
      try { host = new URL(val).hostname; } catch { violations.push(`${key}: unparseable URL ${val.slice(0, 40)}`); continue; }
      if (isLocalhost(host)) continue;
      if (ALLOWED_EXTERNAL_HOSTS.has(host)) continue;
      violations.push(`${key} → ${host} — non-local service, not a whitelisted provider API`);
    }
    expect(violations).toEqual([]);
  });

  it('no Railway host anywhere in the file — Railway is banned, period', () => {
    const railway = lines.filter(l => /railway\.app/.test(l) && !l.trim().startsWith('#'));
    expect(railway).toEqual([]);
  });

  it('QUANT_SERVICE_URL is local when present — MiniCheck lives on this machine', () => {
    const line = lines.find(l => l.startsWith('QUANT_SERVICE_URL='));
    if (!line) return; // absence is fine — the probe fails closed instead
    const val = line.split('=')[1].replace(/\s+#.*$/, '').trim();
    const host = new URL(val).hostname;
    expect(isLocalhost(host)).toBe(true);
  });
});
