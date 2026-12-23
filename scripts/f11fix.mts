try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
import { readFileSync, writeFileSync } from 'fs';
const pool = JSON.parse(readFileSync('scripts/v16-base-full.json', 'utf8'));
const f11 = pool.find((f: any) => f.id === 'F11');
const cands = [
  'In December 2026, Mohammed bin Salman, the crown prince, skipped the G20 summit as Houthi attacks intensified.',
  'In December 2026, Mohammed bin Salman skipped the G20 summit as Houthi attacks intensified.',
];
const doc = `${f11.context ?? ''} ${f11.extract}`.slice(0, 1400);
let src = readFileSync('scripts/v16-note-draft.md', 'utf8');
for (const cand of cands) {
  const ec = fv.deterministicEntityCheck(cand, f11.extract, f11.context ?? '');
  const r = await mcMod.minicheckCheck([{ claim: cand, document: doc }]);
  console.log(cand.slice(0, 60), '| entity:', ec.pass, ec.missing ?? '', '| mc:', r?.results?.[0]?.label);
  if (ec.pass && r?.results?.[0]?.label === 'supported') {
    const before = src.match(/As those attacks intensified, Mohammed bin Salman skipped the G20 summit\.?\s*\[F11\]/);
    if (before) { src = src.replace(before[0], cand + ' [F11]'); writeFileSync('scripts/v16-note-draft.md', src); console.log('SPLICED'); }
    break;
  }
}
process.exit(0);
