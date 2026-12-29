/** v17 Stage A — volumetric extraction on the new corpus (10 sources).
 *  Mirrors stage A of fact-chain-v14: deepExtract per source ->
 *  claims+evidence pairs -> scripts/v17ckpt-a-candidates.json */
import { readFileSync, writeFileSync, existsSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }

async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }

const sources = JSON.parse(readFileSync('scripts/v17-sources.json', 'utf8'));
const OUT = 'scripts/v17ckpt-a-candidates.json';
let candidates: any[] = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : [];
let costUsd = 0;

const { deepExtract } = await imp('../lib/agent/reader-agent-v3');
for (const s of sources) {
  if (candidates.some(c => c.srcRef === s.srcRef)) { console.log(`SRC-${s.srcRef}: cached`); continue; }
  if (s.text.length < 200) { console.log(`SRC-${s.srcRef}: stub skipped`); continue; }
  try {
    const sourceObj = { id: s.srcId, title: s.title, year: s.year, type: s.type, url: s.url };
    const r = await deepExtract(sourceObj, s.text, 'full_text');
    costUsd += (r as any).costUsd ?? 0;
    const pairs: Array<{ fait: string; extract: string }> = [];
    const claims = r.claims ?? [];
    const ce = (r as any).claimEvidence ?? [];
    claims.forEach((c: string, k: number) => { if (ce[k]) pairs.push({ fait: c, extract: ce[k] }); });
    const results = r.results ?? [];
    const re = (r as any).resultEvidence ?? [];
    results.forEach((c: string, k: number) => { if (re[k]) pairs.push({ fait: c, extract: re[k] }); });
    pairs.forEach(p => candidates.push({ ...p, srcRef: s.srcRef, srcId: s.srcId, srcTitle: s.title }));
    console.log(`SRC-${s.srcRef}: ${pairs.length} candidates (${s.text.length} chars)`);
  } catch (e) {
    console.warn(`SRC-${s.srcRef} extraction failed: ${(e as Error).message?.slice(0, 120)}`);
  }
  writeFileSync(OUT, JSON.stringify(candidates, null, 1));
}
writeFileSync('scripts/v17ckpt-a-stats.json', JSON.stringify({ costUsd, total: candidates.length, perSource: candidates.reduce((m: any, c) => { m['SRC-' + c.srcRef] = (m['SRC-' + c.srcRef] ?? 0) + 1; return m; }, {}) }, null, 1));
console.log('DONE', candidates.length, 'cost', costUsd.toFixed(4));
process.exit(0);
