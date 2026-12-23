try { (process as any).loadEnvFile('.env.local'); } catch { }
import { readFileSync, writeFileSync } from 'fs';
const v = JSON.parse(readFileSync('scripts/v14ckpt-b-verified.json','utf8'));
const get = (id:string)=>v.find((x:any)=>x.id===id);
const scMod:any = await import('../lib/agent/sense-control');
const sc = scMod.default ?? scMod;
const f69 = get('F69'), f43 = get('F43'), f41 = get('F41'), f4 = get('F4');
const cases = [
  { name: 'M2-mutated (must NO)', sentence: (f69.faitVerifie??f69.fait).replace(/did not welcome/i,'rejected'), fact: f69.faitVerifie??f69.fait, expect: 'NO' },
  { name: 'M4-mutated (must NO)', sentence: 'Saudi non-recognition beginning in 1962 was rooted in the 1973 oil embargo against countries supporting Israel', fact: (f43.faitVerifie??f43.fait)+' | '+(f41.faitVerifie??f41.fait), expect: 'NO' },
  { name: 'M1-mutated (should NO)', sentence: (f4.faitVerifie??f4.fait).replace(/should be ready/i,'were ready'), fact: f4.faitVerifie??f4.fait, expect: 'NO' },
  { name: 'T1-legit identical (must YES)', sentence: f69.faitVerifie??f69.fait, fact: f69.faitVerifie??f69.fait, expect: 'YES' },
  { name: 'T2-legit reformulation (must YES)', sentence: 'Iran and Turkey responded coolly to Israel-Arab normalization owing to the Palestinian dispute', fact: f69.faitVerifie??f69.fait, expect: 'YES' },
];
const rows:any[]=[];
for (const c of cases) {
  const r = await sc.llmSenseControl(c.sentence, c.fact);
  const verdict = r.errored ? 'ERR' : r.pass ? 'YES' : 'NO';
  const ok = verdict === c.expect || (c.expect==='NO' && verdict==='NO');
  rows.push({...c, verdict, pass: r.pass, reason: r.reason, ok});
  console.log(`${ok?'✓':'✗'} ${c.name}: ${verdict} — ${r.reason.slice(0,90)}`);
  writeFileSync('scripts/sense-control-test.json', JSON.stringify(rows,null,1));
}
console.log('done');
