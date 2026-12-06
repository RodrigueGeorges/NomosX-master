/**
 * Generic OAI-PMH harvester into the NomosX index.
 *   --probe                 Identify every endpoint in the catalogue, report alive/dead (no writes)
 *   --provider hal,econstor  restrict; default = all
 *   --from 2025-01-01       incremental window (default: 30 days ago)
 *   --max-pages 50          per endpoint/set
 *   --dry-run
 * Run on the worker (network). Then: scripts/reembed-sources.ts with EMBEDDING_BACKEND=local.
 */
import { OAI_ENDPOINTS } from '../../lib/index/catalogue';
import { oaiUrl, parseOaiPage } from '../../lib/index/harvest';
import { upsertHarvested } from '../../lib/index/upsert';

const UA = 'NomosX-Index/1.0 (+research harvester; contact via site)';
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function get(url: string): Promise<string> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60_000) });
    if (res.status === 503) { await sleep(Number(res.headers.get('retry-after') ?? 10) * 1000); continue; } // OAI flow control
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  }
  throw new Error('503 after retries');
}

async function main() {
  const only = arg('provider')?.split(',');
  const endpoints = OAI_ENDPOINTS.filter(e => !only || only.includes(e.provider));
  if (process.argv.includes('--probe')) {
    for (const e of endpoints) {
      try {
        const xml = await get(`${e.base}${e.base.includes('?') ? '&' : '?'}verb=Identify`);
        console.log(`${/<repositoryName>/.test(xml) ? 'OK  ' : '??  '} ${e.provider.padEnd(12)} ${e.base}`);
      } catch (err) { console.log(`DEAD ${e.provider.padEnd(12)} ${e.base} — ${(err as Error).message}`); }
    }
    return;
  }
  const from = arg('from') ?? new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const maxPages = Number(arg('max-pages') ?? 50);
  const dry = process.argv.includes('--dry-run');
  for (const e of endpoints) {
    for (const set of e.sets ?? [undefined]) {
      let token: string | null = null; let pages = 0; let total = 0;
      do {
        try {
          const { docs, resumptionToken, error } = parseOaiPage(await get(oaiUrl(e.base, { from, set, token })), e.provider);
          if (error) { console.warn(`[oai] ${e.provider}: ${error}`); break; }
          docs.forEach(d => { d.issuer = d.issuer ?? e.issuer; });
          if (!dry) await upsertHarvested(docs, `oai:${e.provider}`);
          total += docs.length; token = resumptionToken; pages++;
          await sleep(1000); // politeness
        } catch (err) { console.warn(`[oai] ${e.provider} page ${pages}: ${(err as Error).message}`); break; }
      } while (token && pages < maxPages);
      console.log(`[oai] ${e.provider}${set ? `/${set}` : ''}: ${total} records since ${from}${dry ? ' (dry-run)' : ''}`);
    }
  }
}
main().catch(e => { console.error(e); process.exit(1); }).finally(async () => { try { (await import('../../lib/db')).prisma.$disconnect(); } catch { /* */ } });
