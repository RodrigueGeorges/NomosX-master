try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
import { readFileSync, writeFileSync } from 'fs';
const pool = JSON.parse(readFileSync('scripts/v16-base-full.json', 'utf8'));
let src = readFileSync('scripts/v16-note-draft.md', 'utf8');
const lines = src.split('\n');
const log: string[] = [];

async function verify(sent: string, fact: any): Promise<boolean> {
  const ov = (() => {
    const extract = (fact.extract + ' ' + (fact.faitVerifie ?? fact.fait)).replace(/"[^"]*"|“[^”]*”/g, ' ');
    const rawS = sent.replace(/[.,;:!?"“”()]/g, '').split(/\s+/);
    const properSet = new Set(rawS.filter((w, i) => i > 0 && /^[A-Z]/.test(w)).map(w => w.toLowerCase()));
    const sw = fv.normalizeText(sent).split(' ').map((w: string) => properSet.has(w) ? '#' : w);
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
  })();
  if (ov > 7) { console.log('overlap fail', ov); return false; }
  const ec = fv.deterministicEntityCheck(sent, fact.extract, fact.context ?? '');
  if (!ec.pass) { console.log('entity fail', ec.missing); return false; }
  const doc = `${fact.context ?? ''} ${fact.extract}`.slice(0, 1400);
  const r = await mcMod.minicheckCheck([{ claim: sent, document: doc }]);
  return r?.results?.[0]?.label === 'supported';
}

const insertions = [
  {
    id: 'F48',
    sent: 'The Khartoum Resolution of 1967 committed the Arab League to no peace, no recognition and no negotiations with Israel.',
    afterId: 'F24', // insert before it: find the F24 line and insert before
    pos: 'before',
  },
  {
    id: 'F1',
    sent: 'In May 2026, Trump linked a peace deal with Iran to the Abraham Accords.',
    afterId: 'F4',
    pos: 'before',
  },
  {
    id: 'F61',
    sent: 'On December 9, 2026, a projectile fired by the Iran-backed Houthis struck the Kingdom Tower in Riyadh, injuring 13 people.',
    afterId: 'F11',
    pos: 'after',
  },
];
for (const ins of insertions) {
  const fact = pool.find((f: any) => f.id === ins.id);
  if (!fact) { log.push(ins.id + ' no fact'); continue; }
  const ok = await verify(ins.sent, fact);
  if (!ok) { log.push(ins.id + ' NOT VERIFIED — skipped'); continue; }
  const idx = lines.findIndex(l => new RegExp(`\[${ins.afterId}\]\s*$`).test(l.trim()) && !l.trim().startsWith('*'));
  if (idx < 0) { log.push(ins.id + ' anchor ' + ins.afterId + ' not found'); continue; }
  const at = ins.pos === 'before' ? idx : idx + 1;
  lines.splice(at, 0, ins.sent + ` [${ins.id}]`, '');
  log.push(ins.id + ' inserted+verified');
}
// drop F10 from appuis (content not in note as a fait sentence)
src = lines.join('\n');
src = src.replace('[F62, F10, F6]', '[F62, F6]');
writeFileSync('scripts/v16-note-draft.md', src);
log.push('words now: ' + src.split(/\s+/).length);
console.log(log.join('\n'));
process.exit(0);
