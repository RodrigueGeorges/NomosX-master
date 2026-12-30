import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const fv = await import('../lib/agent/fact-verifier');
const mcMod = await import('../lib/quant/minicheck-client');
const minicheckCheck = mcMod.minicheckCheck;
const base: any[] = JSON.parse(readFileSync('scripts/v19-base.json', 'utf8'));
function overlapDirective(sentence: string, extractRaw: string): number {
  const extract = extractRaw.replace(/"[^"]*"|“[^”]*”/g, ' ');
  const rawS = sentence.replace(/[.,;:!?"“”()]/g, '').split(/\s+/);
  const properSet = new Set(rawS.filter((w, i) => i > 0 && /^[A-Z]/.test(w)).map(w => w.toLowerCase()));
  const sw = fv.normalizeText(sentence).split(' ').map((w: string) => properSet.has(w) ? '#' : w);
  const ej = fv.normalizeText(extract).split(' ').map((w: string) => properSet.has(w) ? '#' : w).join(' ');
  let best = 0;
  for (let n = Math.min(sw.length, 14); n > best; n--) {
    for (let i = 0; i + n <= sw.length; i++) {
      const gram = sw.slice(i, i + n).join(' ');
      if (gram.includes('#')) continue;
      if (gram.length > 4 && ej.includes(gram)) { best = n; break; }
    }
    if (best >= n) break;
  }
  return best;
}
const IDS = ['F233','F234','F235','F236','F237'];
const out: Record<string, any> = {};
for (const id of IDS) {
  const f = base.find(x => x.id === id)!;
  const claim = String(f.faitVerifie ?? f.fait);
  const ov = overlapDirective(claim, String(f.extract ?? ''));
  const ec = fv.deterministicEntityCheck(claim, String(f.extract ?? ''), String(f.context ?? ''));
  const doc = `${f.context ?? ''} ${f.extract}`.slice(0, 1400);
  const r = await minicheckCheck([{ claim, document: doc }]);
  const m = r?.results?.[0];
  out[id] = { overlap: ov, entity: ec.pass ? 'pass' : 'FAIL:' + (ec.missing ?? []).join(','), minicheck: m?.label, score: m?.score, raw: m?.raw, pass: ov <= 7 && ec.pass && m?.label === 'supported' };
  console.log(id, JSON.stringify(out[id]));
}
writeFileSync('scripts/v19-fact-results.json', JSON.stringify(out, null, 1));
process.exit(0);
