try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
const scMod = await imp('../lib/agent/sense-control');
import { readFileSync, writeFileSync } from 'fs';
const base: any[] = JSON.parse(readFileSync('scripts/v15ckpt-b6-final.json', 'utf8'));
const f = base.find(x => x.id === 'F5');
// directive overlap: exclude proper nouns AND quoted spans of the extract
function overlapDirective(sentence: string, extractRaw: string): number {
  const extract = extractRaw.replace(/"[^"]*"|“[^”]*”/g, ' '); // quoted spans excluded
  const rawS = sentence.replace(/[.,;:!?"“”()]/g, '').split(/\s+/);
  const properSet = new Set(rawS.filter((w, i) => i > 0 && /^[A-Z]/.test(w)).map(w => w.toLowerCase()));
  const sw = fv.normalizeText(sentence).split(' ').map(w => properSet.has(w) ? '#' : w);
  const ej = fv.normalizeText(extract).split(' ').map(w => properSet.has(w) ? '#' : w).join(' ');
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
const v = 'In November 2025, Crown Prince Mohammed bin Salman told Trump his kingdom was open to joining the Abraham Accords provided a clear path toward a two-state solution existed.';
const ov = overlapDirective(v, f.extract);
const ec = fv.deterministicEntityCheck(v, f.extract, f.context ?? '');
const sc = await scMod.llmSenseControl(v, f.faitVerifie ?? f.fait);
const doc = `${f.context ?? ''} ${f.extract}`.slice(0, 1400);
const r = await mcMod.minicheckCheck([{ claim: v, document: doc }]);
console.log('overlap*:', ov, '| entity:', ec.pass, '| sense:', sc.pass, (sc.reason ?? '').slice(0, 80), '| mc:', r?.results?.[0]?.label);
if (ov <= 7 && ec.pass && sc.pass && r?.results?.[0]?.label === 'supported') {
  const note = readFileSync('scripts/v15-note-draft.md', 'utf8');
  const lines = note.split('\n');
  let replaced = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/\[F5\]/.test(lines[i]) && lines[i].includes('de facto')) {
      lines[i] = v + ' [F5]';
      replaced++;
    }
  }
  writeFileSync('scripts/v15-note-draft.md', lines.join('\n'));
  console.log('SPLICED — replaced', replaced, 'sentence(s)');
} else {
  console.log('NOT SPLICED — verification failed');
}
process.exit(0);
