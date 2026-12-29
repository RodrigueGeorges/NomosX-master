import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const base: any[] = JSON.parse(readFileSync('scripts/v18-base.json', 'utf8'));
const cases: [string,string[]][] = [
 ["The text sent to Congress in August did not contain Trump's condition.",["F217"]],
 ["The UAE, Bahrain, Morocco and Sudan joined between September 2020 and January 2021.",["F221","F222","F223"]],
];
const pairs = cases.map(([s,ids]) => {
  const fs = ids.map(id => base.find(x=>x.id===id)!).filter(Boolean);
  return { claim: s, document: (fs.map(f=>f.extract).join('\n---\n')+'\nCTX: '+fs.map(f=>f.context??'').join(' | ')).slice(0,3500) };
});
const out:any[]=[];
for (let i=0;i<pairs.length;i++){
  const r = await minicheckCheck([pairs[i]]);
  const m = r?.results?.[0];
  out.push({claim:cases[i][0],label:m?.label,score:m?.score,raw:m?.raw,facts:cases[i][1]});
  console.log(i, m?.label, m?.score, m?.raw);
}
writeFileSync('scripts/v18-recheck2.json',JSON.stringify(out,null,1));
process.exit(0);
