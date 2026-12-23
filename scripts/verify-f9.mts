try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const mcMod = await imp('../lib/quant/minicheck-client');
import { readFileSync } from 'fs';
const base: any[] = JSON.parse(readFileSync('scripts/v15ckpt-b6-final.json', 'utf8'));
const f9 = base.find(x => x.id === 'F9');
const f10 = base.find(x => x.id === 'F10');
const variants = [
  { id: 'F9a', f: f9, text: 'In May 2026, Trump and his top diplomat Marco Rubio gave differing assessments of when a deal to end the Iran war might come.' },
  { id: 'F9b', f: f9, text: 'Trump and his top diplomat Marco Rubio gave differing assessments of when a deal to end the Iran war might come.' },
  { id: 'F10a', f: f10, text: 'In December 2026, Donald Trump said he expected Saudi Arabia to join the Abraham Accords hopefully soon.' },
  { id: 'F10b', f: f10, text: 'Donald Trump said he expected Saudi Arabia to join the Abraham Accords hopefully soon.' },
  { id: 'F10c', f: f10, text: 'In December 2026, Donald Trump said he expected Saudi Arabia to join the Abraham Accords soon.' },
];
for (const v of variants) {
  const doc = `${v.f.context ?? ''} ${v.f.extract}`.slice(0, 1400);
  const r = await mcMod.minicheckCheck([{ claim: v.text, document: doc }]);
  console.log(v.id, '| minicheck:', r?.results?.[0]?.label, JSON.stringify(r?.results?.[0]?.probability));
  console.log('   ctx-head:', (v.f.context ?? '').slice(0, 130));
}
process.exit(0);
