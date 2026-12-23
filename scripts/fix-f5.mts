try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
import { readFileSync } from 'fs';
const base: any[] = JSON.parse(readFileSync('scripts/v15ckpt-b6-final.json', 'utf8'));
const f = base.find(x => x.id === 'F5');
const variants = [
  'In November 2025, Saudi Crown Prince Mohammed bin Salman told Trump the kingdom was open to joining the Abraham Accords, provided a clear path toward a two-state solution existed.',
  'Saudi Crown Prince Mohammed bin Salman told Trump in November 2025 that the kingdom was open to joining the Abraham Accords, as long as a clear path toward a two-state solution existed.',
];
function overlap(sentence: string, extract: string): number {
  const sw = fv.normalizeText(sentence).split(' ');
  const ej = fv.normalizeText(extract).split(' ').join(' ');
  let best = 0;
  for (let n = Math.min(sw.length, 14); n > best; n--) {
    for (let i = 0; i + n <= sw.length; i++) {
      const gram = sw.slice(i, i + n).join(' ');
      if (gram.length > 4 && ej.includes(gram)) { best = n; break; }
    }
    if (best >= n) break;
  }
  return best;
}
for (const v of variants) {
  const ov = overlap(v, f.extract);
  const ec = fv.deterministicEntityCheck(v, f.extract, f.context ?? '');
  const doc = `${f.context ?? ''} ${f.extract}`.slice(0, 1400);
  const r = await mcMod.minicheckCheck([{ claim: v, document: doc }]);
  console.log('| overlap:', ov, '| entity:', ec.pass, '| minicheck:', r?.results?.[0]?.label, '\n ', v.slice(0, 100));
}
process.exit(0);
