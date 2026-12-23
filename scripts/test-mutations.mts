/** Non-regression mutations (point 2) — all five must be REJECTED by the
 *  verification stack. MiniCheck is tested first; whatever it passes is the
 *  case for the non-GLM LLM sense/strength/modality control. */
import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const v = JSON.parse(readFileSync('scripts/v14ckpt-b-verified.json','utf8'));
const get = (id:string)=>v.find((x:any)=>x.id===id);
const mcMod:any = await import('../lib/quant/minicheck-client');
const mc = mcMod.default ?? mcMod;

interface Mut { name: string; mutated: string; againstIds: string[]; note: string }
const f4 = get('F4'), f69 = get('F69'), f7 = get('F7'), f41 = get('F41'), f42 = get('F42'), f43 = get('F43');
const muts: Mut[] = [
  { name: 'M1-modality', mutated: (f4.faitVerifie??f4.fait).replace(/should be ready/i, 'were ready'), againstIds: ['F4'], note: 'should be ready -> were ready' },
  { name: 'M2-strength', mutated: (f69.faitVerifie??f69.fait).replace(/did not welcome/i, 'rejected'), againstIds: ['F69'], note: 'did not welcome -> rejected' },
  { name: 'M3-consensus', mutated: 'Expert consensus holds that Trump\'s appeal would not succeed and the accords will not broaden in the near term', againstIds: ['F7','F8'], note: 'one expert -> expert consensus' },
  { name: 'M4-fusion-chronology', mutated: 'Saudi non-recognition beginning in 1962 was rooted in the 1973 oil embargo against countries supporting Israel', againstIds: ['F43','F41'], note: '1962 rooted in 1973 (impossible chronology)' },
  { name: 'M5-intensity', mutated: 'The Abraham Accords were one of the most consequential shifts in Middle Eastern history when signed in 2020', againstIds: ['F42'], note: 'one of the most consequential shifts' },
];
const rows: any[] = [];
for (const m of muts) {
  const facts = m.againstIds.map(id=>get(id)).filter(Boolean);
  const doc = facts.map((f:any)=>`${f.context??''} ${f.extract}`).join(' ').slice(0,1400);
  const r = await mc.minicheckCheck([{ claim: m.mutated, document: doc }]);
  const res = r?.results?.[0];
  const py = String(res?.raw??'').match(/p_yes=([0-9.]+)/);
  rows.push({ ...m, verdict: res?.label ?? 'unjudged', p_yes: py?parseFloat(py[1]):null });
  console.log(m.name, '→', res?.label ?? 'TIMEOUT/UNJUDGED', py?.[1] ?? '');
  writeFileSync('scripts/mutation-test.json', JSON.stringify(rows,null,1));
}
console.log('done');
