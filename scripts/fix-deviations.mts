try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
import { readFileSync, writeFileSync } from 'fs';
const pool = JSON.parse(readFileSync('scripts/v16-base-full.json', 'utf8'));
function overlap(sentence: string, extractRaw: string): number {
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
const jobs = [
  { id: 'F36', old: /Gulf states gained access to Israeli defense technologies and intelligence capabilities through normalization\.\s*\[F36\]/, sent: 'Normalization opened Israeli defense and intelligence capabilities to Gulf states and reinforced their national security.' },
  { id: 'F43', old: /The Gaza conflict and Houthi attacks earlier drew Washington and Riyadh together, prompting resumed US military supplies to Saudi Arabia\.\s*\[F43\]/, sent: 'The Gaza conflict and Houthi attacks earlier drew Washington and Riyadh together, leading Biden to announce in August 2024 that military supplies to Saudi Arabia would resume.' },
  { id: 'F5', old: /Mohammed bin Salman told Trump in November 2025 the kingdom was open to joining the accords if there was a clear path to a two-state solution\.\s*\[F5\]/, sent: 'In November 2025, Crown Prince Mohammed bin Salman told Trump the kingdom stood ready to enter the Abraham Accords provided a viable path toward a two-state solution existed.' },
];
let src = readFileSync('scripts/v16-note-draft.md', 'utf8');
for (const j of jobs) {
  const fact = pool.find((f: any) => f.id === j.id);
  const ov = overlap(j.sent, fact.extract + ' ' + (fact.faitVerifie ?? fact.fait));
  const ec = fv.deterministicEntityCheck(j.sent, fact.extract, fact.context ?? '');
  const doc = `${fact.context ?? ''} ${fact.extract}`.slice(0, 1400);
  const r = await mcMod.minicheckCheck([{ claim: j.sent, document: doc }]);
  const mc = r?.results?.[0]?.label;
  console.log(j.id, '| overlap:', ov, '| entity:', ec.pass, '| mc:', mc);
  if (ov <= 7 && ec.pass && mc === 'supported') {
    if (j.old.test(src)) {
      src = src.replace(j.old, j.sent + ' [' + j.id + ']');
      console.log(j.id, 'SPLICED');
    } else console.log(j.id, 'pattern not found in note');
  } else console.log(j.id, 'NOT VERIFIED — not spliced');
}
writeFileSync('scripts/v16-note-draft.md', src);
console.log('words:', src.split(/\s+/).length);
process.exit(0);
