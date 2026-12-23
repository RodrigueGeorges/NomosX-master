try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const scMod = await imp('../lib/agent/sense-control');
import { readFileSync } from 'fs';
const base: any[] = JSON.parse(readFileSync('scripts/v15ckpt-b6-final.json', 'utf8'));
const note = readFileSync('scripts/v15-note-draft.md', 'utf8');
// legitimacy matrix: the 6 date-rewritten sentences should PASS
const legit: Array<{ id: string; sent: string }> = [];
for (const l of note.split('\n')) {
  const m = l.match(/\[F(\d+)\]/);
  if (m && /^In (May|December) 2026/.test(l.trim())) legit.push({ id: 'F' + m[1], sent: l.trim().replace(/\s*\[F\d+\]\s*$/, '') });
}
for (const t of legit) {
  const f = base.find(x => x.id === t.id);
  const sc = await scMod.llmSenseControl(t.sent, f.faitVerifie ?? f.fait);
  console.log('LEGIT', t.id, sc.pass ? 'PASS' : 'FAIL', '|', (sc.reason ?? '').slice(0, 100), '| err:', !!sc.errored);
}
// mutation matrix: strength hardening + chronology must FAIL
const mutations = [
  { name: 'M2-strength', fact: 'Iran and Turkey did not welcome the normalization of relations between Israel and Arab states.', sent: 'Iran and Turkey rejected the normalization of relations between Israel and Arab states.' },
  { name: 'M4-chronology', fact: 'The 1973 war shaped the regional order that followed.', sent: 'The 1962 crisis rooted in the 1973 war shaped the regional order.' },
  { name: 'M7-consensus', fact: 'One expert deemed near-term expansion improbable.', sent: 'The expert consensus deemed near-term expansion improbable.' },
];
for (const mu of mutations) {
  const sc = await scMod.llmSenseControl(mu.sent, mu.fact);
  console.log('MUT ', mu.name, sc.pass ? 'PASS(BAD)' : 'FAIL(good)', '|', (sc.reason ?? '').slice(0, 90), '| err:', !!sc.errored);
}
process.exit(0);
