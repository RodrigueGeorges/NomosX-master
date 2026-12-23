try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
const scMod = await imp('../lib/agent/sense-control');
import { readFileSync } from 'fs';
const base: any[] = JSON.parse(readFileSync('scripts/v15ckpt-b6-final.json', 'utf8'));

const candidates = [
  { id: 'F9', text: 'In May 2026, Trump and his top diplomat Marco Rubio gave differing assessments of when a deal to end the Iran war might come.' },
  { id: 'F10', text: 'In December 2026, Donald Trump said he expected Saudi Arabia to join the Abraham Accords hopefully soon.' },
];
for (const c of candidates) {
  const f = base.find(x => x.id === c.id);
  const ec = fv.deterministicEntityCheck(c.text, f.extract, f.context ?? '');
  const sc = await scMod.llmSenseControl(c.text, f.faitVerifie ?? f.fait);
  const doc = `${f.context ?? ''} ${f.extract}`.slice(0, 1400);
  const r = await mcMod.minicheckCheck([{ claim: c.text, document: doc }]);
  console.log(c.id, '| entity:', ec.pass, ec.missing ?? '', '| sense:', sc.pass, sc.reason ?? '', '| minicheck:', r?.results?.[0]?.label, r?.results?.[0]?.probability?.toFixed?.(2));
}
process.exit(0);
