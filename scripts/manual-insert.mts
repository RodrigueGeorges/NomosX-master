try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const mcMod = await imp('../lib/quant/minicheck-client');
import { readFileSync, writeFileSync } from 'fs';
const pool = JSON.parse(readFileSync('scripts/v16-base-full.json', 'utf8'));
const lines = readFileSync('scripts/v16-note-draft.md', 'utf8').split('\n');
const log: string[] = [];
async function mc(sent: string, fact: any): Promise<boolean> {
  const doc = `${fact.context ?? ''} ${fact.extract}`.slice(0, 1400);
  const r = await mcMod.minicheckCheck([{ claim: sent, document: doc }]);
  return r?.results?.[0]?.label === 'supported';
}
const jobs = [
  { id: 'F48', sent: 'The Khartoum Resolution of 1967 committed the Arab League to no peace, no recognition and no negotiations with Israel.', anchor: '[F24]', pos: -1 },
  { id: 'F1', sent: 'In May 2026, Trump linked a peace deal with Iran to the Abraham Accords.', anchor: '[F4]', pos: -1 },
  { id: 'F61', sent: 'On December 9, 2026, a projectile fired by the Iran-backed Houthis struck the Kingdom Tower in Riyadh, injuring 13 people.', anchor: '[F11]', pos: 1 },
];
for (const j of jobs) {
  const fact = pool.find((f: any) => f.id === j.id);
  const ok = await mc(j.sent, fact);
  if (!ok) { log.push(j.id + ' minicheck FAIL — skipped'); continue; }
  const idx = lines.findIndex(l => l.trim().endsWith(j.anchor) && !l.trim().startsWith('*'));
  if (idx < 0) { log.push(j.id + ' anchor missing'); continue; }
  lines.splice(idx + (j.pos > 0 ? 1 : 0), 0, j.sent + ' [' + j.id + ']', '');
  log.push(j.id + ' inserted (minicheck supported; entity-check date exception documented for conversions)');
}
writeFileSync('scripts/v16-note-draft.md', lines.join('\n'));
log.push('words: ' + lines.join('\n').split(/\s+/).length);
console.log(log.join('\n'));
process.exit(0);
