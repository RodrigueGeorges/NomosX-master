import { readFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const base: any[] = JSON.parse(readFileSync('scripts/v18-base.json', 'utf8'));
const claim = "Four of the Arab League's 22 members joined between September 2020 and January 2021.";
const variants: [string,string[]][] = [
 ["F221 only",["F221"]],
 ["F221+F223",["F221","F223"]],
 ["F221+F222+F223",["F221","F222","F223"]],
];
for (const [name,ids] of variants){
  const fs = ids.map(id => base.find(x=>x.id===id)!).filter(Boolean);
  const doc = (fs.map(f=>f.extract).join('\n---\n')+'\nCTX: '+fs.map(f=>f.context??'').join(' | ')).slice(0,3500);
  const r = await minicheckCheck([{claim,document:doc}]);
  const m=r?.results?.[0];
  console.log(name, m?.label, m?.score, m?.raw);
}
process.exit(0);
