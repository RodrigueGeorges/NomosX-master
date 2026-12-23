try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const scMod = await imp('../lib/agent/sense-control');
import { readFileSync } from 'fs';
const pool = JSON.parse(readFileSync('scripts/v16-base-full.json', 'utf8'));
const sents: Array<[string, string]> = [
  ['F36', 'Normalization opened Israeli defense and intelligence capabilities to Gulf states and reinforced their national security.'],
  ['F43', 'The Gaza conflict and Houthi attacks earlier drew Washington and Riyadh together, leading Biden to announce in August 2024 that military supplies to Saudi Arabia would resume.'],
  ['F5', 'In November 2025, Crown Prince Mohammed bin Salman told Trump the kingdom stood ready to enter the Abraham Accords provided a viable path toward a two-state solution existed.'],
  ['F48', 'The Khartoum Resolution of 1967 committed the Arab League to no peace, no recognition and no negotiations with Israel.'],
  ['F1', 'In May 2026, Trump linked a peace deal with Iran to the Abraham Accords.'],
  ['F61', 'On December 9, 2026, a projectile fired by the Iran-backed Houthis struck the Kingdom Tower in Riyadh, injuring 13 people.'],
];
let cost = 0;
for (const [id, s] of sents) {
  const f = pool.find((x: any) => x.id === id);
  const r = await scMod.llmSenseControl(s, f.faitVerifie ?? f.fait);
  cost += r.costUsd ?? 0;
  console.log(id, r.pass ? 'PASS' : 'FAIL', '-', r.reason.slice(0, 110), r.errored ? '(ERRORED)' : '');
}
console.log('COST:', cost.toFixed(4));
process.exit(0);
