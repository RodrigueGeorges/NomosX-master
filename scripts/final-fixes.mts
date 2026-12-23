try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
import { readFileSync, writeFileSync } from 'fs';
const pool = JSON.parse(readFileSync('scripts/v16-base-full.json', 'utf8'));
let src = readFileSync('scripts/v16-note-draft.md', 'utf8');
const log: string[] = [];

// 1. floating referent + introduction + date for F11
const f11 = pool.find((f: any) => f.id === 'F11');
const cand11 = 'In December 2026, Crown Prince Mohammed bin Salman skipped the G20 summit as Houthi attacks intensified.';
const ec = fv.deterministicEntityCheck(cand11, f11.extract, f11.context ?? '');
const doc = `${f11.context ?? ''} ${f11.extract}`.slice(0, 1400);
const r = await mcMod.minicheckCheck([{ claim: cand11, document: doc }]);
if (ec.pass && r?.results?.[0]?.label === 'supported') {
  const before = src.match(/As those attacks intensified, Mohammed bin Salman skipped the G20 summit\.?\s*\[F11\]/);
  if (before) {
    src = src.replace(before[0], cand11 + ' [F11]');
    log.push('F11 floating referent fixed + introduced + dated (verified entity+minicheck)');
  } else log.push('F11 pattern not found');
} else log.push(`F11 candidate NOT verified (entity:${ec.pass} mc:${r?.results?.[0]?.label}) — left as-is`);

// 2. pronoun "he" -> Trump in F16 sentence
if (src.includes('In December 2026 he described Iran')) {
  src = src.replace('In December 2026 he described Iran', 'In December 2026, Trump described Iran');
  log.push('F16 pronoun resolved to Trump');
}

// 3. drop the redundant long analysis [F51,F56,F24] (deletion is always safe)
const long = src.match(/\*NomosX analysis \[F51, F56, F24\]:\*[^\n]+/);
if (long) {
  src = src.replace(long[0] + '\n', '');
  log.push('redundant 70-word analysis dropped');
}
writeFileSync('scripts/v16-note-draft.md', src);
log.push('words now: ' + src.split(/\s+/).length);
console.log(log.join('\n'));
process.exit(0);
