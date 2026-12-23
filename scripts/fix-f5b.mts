try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
import { readFileSync } from 'fs';
const base: any[] = JSON.parse(readFileSync('scripts/v15ckpt-b6-final.json', 'utf8'));
const f = base.find(x => x.id === 'F5');
// overlap per the actual directive: consecutive words shared outside proper
// nouns, titles and quoted spans. Proper-noun detection: capitalized tokens
// (sentence-initial excluded) in BOTH texts.
function overlapDirective(sentence: string, extract: string): number {
  const norm = (s: string) => fv.normalizeText(s);
  const sWords = norm(sentence).split(' ');
  const eWords = norm(extract).split(' ');
  const isProper = (w: string, arr: string[], i: number) => {
    const orig = w;
    return i > 0 && /^[A-Z]/.test(orig) && !/^(The|A|An|In|On|At)$/.test(orig);
  };
  // rebuild capitalized form: normalizeText preserves case? test with raw tokens
  const rawS = sentence.replace(/[.,;:!?"“”()]/g, '').split(/\s+/);
  const properSet = new Set(rawS.filter((w, i) => i > 0 && /^[A-Z]/.test(w)).map(w => w.toLowerCase()));
  const sw = sWords.map(w => properSet.has(w) ? '#' : w);
  const ej = eWords.map(w => properSet.has(w) ? '#' : w).join(' ');
  let best = 0;
  for (let n = Math.min(sw.length, 14); n > best; n--) {
    for (let i = 0; i + n <= sw.length; i++) {
      const gram = sw.slice(i, i + n).join(' ');
      if (gram.includes('#')) continue; // runs containing proper nouns don't count
      if (gram.length > 4 && ej.includes(gram)) { best = n; break; }
    }
    if (best >= n) break;
  }
  return best;
}
const variants = [
  'In November 2025, Crown Prince Mohammed bin Salman told Trump his kingdom was open to joining the Abraham Accords provided a viable path to Palestinian statehood existed.',
  'In November 2025, Crown Prince Mohammed bin Salman told Trump the kingdom was open to the Abraham Accords provided a clear path toward a two-state solution existed.',
];
for (const v of variants) {
  const ov = overlapDirective(v, f.extract);
  const ec = fv.deterministicEntityCheck(v, f.extract, f.context ?? '');
  const doc = `${f.context ?? ''} ${f.extract}`.slice(0, 1400);
  const r = await mcMod.minicheckCheck([{ claim: v, document: doc }]);
  console.log('| overlap*:', ov, '| entity:', ec.pass, ec.missing ?? '', '| mc:', r?.results?.[0]?.label, '\n ', v.slice(0, 95));
}
process.exit(0);
