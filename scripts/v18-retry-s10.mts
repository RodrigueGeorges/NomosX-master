import { readFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const base: any[] = JSON.parse(readFileSync('scripts/v18-base.json', 'utf8'));
const claim = "Offered a middle option in 2025, 28% of Saudis described such ties as neutral, and 3% as positive.";
const variants: [string,string[]][] = [
 ["v1 F210+F209+F224",["F210","F209","F224"]],
 ["v2 F210+F224",["F210","F224"]],
 ["v3 F210 only",["F210"]],
];
for (const [name,ids] of variants){
  const fs = ids.map(id => base.find(x=>x.id===id)!).filter(Boolean);
  const doc = (fs.map(f=>f.extract).join('\n---\n')+'\nCTX: '+fs.map(f=>f.context??'').join(' | ')).slice(0,3500);
  const r = await minicheckCheck([{claim,document:doc}]);
  const m=r?.results?.[0];
  console.log(name, m?.label, m?.score, m?.raw);
}
process.exit(0);
