import { readFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const base: any[] = JSON.parse(readFileSync('scripts/v18-base.json', 'utf8'));
const cases: [string,string[]][] = [
 ["Offered a middle option in 2025, 28% of Saudis described such ties as neutral, and 3% as positive.",["F210"]],
 ["The 2002 Arab Peace Initiative offered Israel normal relations with the Arab states in return for full withdrawal, a Palestinian state with East Jerusalem as its capital, and an agreed solution for refugees.",["F228","F147","F144"]],
];
const pairs = cases.map(([s,ids]) => {
  const fs = ids.map(id => base.find(x=>x.id===id)!).filter(Boolean);
  return { claim: s, document: (fs.map(f=>f.extract).join('\n---\n')+'\nCTX: '+fs.map(f=>f.context??'').join(' | ')).slice(0,3500) };
});
for (let i=0;i<pairs.length;i++){
  const r = await minicheckCheck([pairs[i]]);
  const m = r?.results?.[0];
  console.log(i, m?.label, m?.score, m?.raw);
}
process.exit(0);
