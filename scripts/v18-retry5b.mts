import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const base: any[] = JSON.parse(readFileSync('scripts/v18-base.json', 'utf8'));
const cases: [string,string[]][] = [
 ["Offered a middle option in 2025, 28% of Saudis described such ties as neutral, and 3% as positive.",["F210"]],
 ["The 2002 Arab Peace Initiative offered Israel normal relations with the Arab states in return for full withdrawal, a Palestinian state with East Jerusalem as its capital, and an agreed solution for refugees.",["F147","F144","F150","F148","F149"]],
 ["Bahrain, the UAE, Morocco and Sudan moved before any of those terms were met.",["F221","F222"]],
 ["The nuclear lever is also weaker than it looks: the condition does not appear in the text sent to Congress.",["F217"]],
 ["Four of the Arab League's 22 members joined between September 2020 and January 2021.",["F221","F222"]],
];
const pairs = cases.map(([s,ids]) => {
  const fs = ids.map(id => base.find(x=>x.id===id)!).filter(Boolean);
  return { claim: s, document: (fs.map(f=>f.extract).join('\n---\n')+'\nCTX: '+fs.map(f=>f.context??'').join(' | ')).slice(0,3500) };
});
const out:any[]=[];
for (let round=0;round<2;round++){
  for (let i=0;i<pairs.length;i++){
    const r = await minicheckCheck([pairs[i]]);
    const m = r?.results?.[0];
    out.push({round,i,label:m?.label,score:m?.score,p_yes:m?.raw});
    console.log('r'+round,i,m?.label,m?.score,m?.raw);
  }
}
writeFileSync('scripts/v18-retry5b.json',JSON.stringify(out,null,1));
process.exit(0);
