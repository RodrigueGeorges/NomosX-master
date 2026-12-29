import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const fv = await import('../lib/agent/fact-verifier');
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const base: any[] = JSON.parse(readFileSync('scripts/v18-base.json', 'utf8'));
const map: any[] = JSON.parse(readFileSync('scripts/v18-sentence-map.json', 'utf8'));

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

const pairs = map.map(m => {
  const fs = m.facts.map((id: string) => base.find(x => x.id === id)!).filter(Boolean);
  const doc = (fs.map(f => f.extract).join('\n---\n') + '\nCTX: ' + fs.map(f => f.context ?? '').join(' | ')).slice(0, 1800);
  return { claim: m.sentence, document: doc };
});
const results: any[] = [];
for (let i = 0; i < pairs.length; i += 4) {
  const r = await minicheckCheck(pairs.slice(i, i + 4));
  (r?.results ?? []).forEach((x: any, k: number) => results[i + k] = x);
}
const out: any[] = [];
map.forEach((m, i) => {
  const fs = m.facts.map((id: string) => base.find(x => x.id === id)!).filter(Boolean);
  const extractAll = fs.map(f => f.extract).join('\n');
  const ctxAll = fs.map(f => f.context ?? '').join(' ');
  const ov = overlapDirective(m.sentence, extractAll);
  const ec = fv.deterministicEntityCheck(m.sentence, extractAll, ctxAll);
  const mc = results[i];
  const label = mc?.label ?? 'unjudged';
  out.push({ id: m.id, src: m.src, facts: m.facts, overlap: ov, entity: ec.pass ? 'pass' : 'FAIL:' + (ec.missing ?? []).join(','), minicheck: label, p_yes: mc?.p_yes ?? null, sentence: m.sentence });
  console.log(m.id, JSON.stringify({ ov, entity: out[i].entity, minicheck: label, p: mc?.p_yes ?? null }));
});
writeFileSync('scripts/v18-sentence-results.json', JSON.stringify(out, null, 1));
process.exit(0);
