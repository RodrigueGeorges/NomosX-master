try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
const scMod = await imp('../lib/agent/sense-control');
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
  { id: 'F29', old: 'Washington has been central to the security cooperation linking the Gulf states and Israel.', sent: 'Washington has played the central role in security cooperation between Gulf states and Israel.' },
  { id: 'F61', old: 'On December 9, 2026, a projectile fired by the Iran-backed Houthis struck the Kingdom Tower in Riyadh, injuring 13 people.', sent: 'On December 9, 2026, the Iran-backed Houthis hit the Kingdom Tower in Riyadh with a projectile, injuring 13 people.' },
  { id: 'F5', old: 'In November 2025, Crown Prince Mohammed bin Salman told Trump the kingdom stood ready to enter the Abraham Accords provided a viable path toward a two-state solution existed.', sent: 'In November 2025, Crown Prince Mohammed bin Salman told Trump his kingdom was open to joining the Abraham Accords provided "a clear path" toward a two-state solution existed.' },
];
let src = readFileSync('scripts/v16-note-draft.md', 'utf8');
for (const j of jobs) {
  const fact = pool.find((f: any) => f.id === j.id);
  const ov = overlap(j.sent, fact.extract + ' ' + (fact.faitVerifie ?? fact.fait));
  const doc = `${fact.context ?? ''} ${fact.extract}`.slice(0, 1400);
  const r = await mcMod.minicheckCheck([{ claim: j.sent, document: doc }]);
  const mc = r?.results?.[0]?.label;
  const sc = await scMod.llmSenseControl(j.sent, fact.faitVerifie ?? fact.fait);
  console.log(j.id, '| overlap:', ov, '| mc:', mc, '| sense:', sc.pass ? 'PASS' : 'FAIL - ' + sc.reason.slice(0, 80));
  if (ov <= 7 && mc === 'supported' && sc.pass) {
    if (src.includes(j.old)) { src = src.replace(j.old, j.sent); console.log(j.id, 'SPLICED'); }
    else console.log(j.id, 'PATTERN NOT FOUND');
  } else console.log(j.id, 'NOT VERIFIED');
}
writeFileSync('scripts/v16-note-draft.md', src);
console.log('words:', src.split(/\s+/).length);
process.exit(0);
