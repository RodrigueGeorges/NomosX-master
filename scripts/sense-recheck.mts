try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const scMod = await imp('../lib/agent/sense-control');
import { readFileSync } from 'fs';
const base: any[] = JSON.parse(readFileSync('scripts/v15ckpt-b6-final.json', 'utf8'));
const note = readFileSync('scripts/v15-note-draft.md', 'utf8');
const lines = note.split('\n').filter(l => /\[F\d+\]/.test(l));
const targets: Array<{ id: string; sent: string }> = [];
for (const l of lines) {
  const m = l.match(/\[F(\d+)\]/);
  if (!m) continue;
  if (!/^(In (May|December) 2026)/.test(l.trim())) continue;
  targets.push({ id: 'F' + m[1], sent: l.trim().replace(/\s*\[F\d+\]\s*$/, '') });
}
console.log('re-checking sense for', targets.length, 'date-rewritten sentences');
for (const t of targets) {
  const f = base.find(x => x.id === t.id);
  if (!f) { console.log(t.id, 'no fact'); continue; }
  const sc = await scMod.llmSenseControl(t.sent, f.faitVerifie ?? f.fait);
  console.log(t.id, '| sense:', sc.pass ? 'PASS' : 'FAIL', '|', (sc.reason ?? '').slice(0, 110));
}
process.exit(0);
