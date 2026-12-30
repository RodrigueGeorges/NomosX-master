import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const base: any[] = JSON.parse(readFileSync('scripts/v18-base.json', 'utf8'));
const cases: [string,string[]][] = [
 ["The 2002 Arab Peace Initiative offered Israel normal relations with the Arab states",["F228","F147"]],
 ["In return it asked for full withdrawal, an agreed solution for refugees, and a Palestinian state whose capital would be East Jerusalem",["F228","F144"]],
 ["During his campaign, Eisenkot promised that he would not allow a Palestinian state while in office",["F180"]],
];
const pairs = cases.map(([s,ids]) => {
  const doc = ids.map(id => {
    const f = base.find(x=>x.id===id)!;
    return `${f.context ?? ''} ${f.extract}`;
  }).join('\n');
  return { claim: s, document: doc.slice(0,2000) };
});
const r = await minicheckCheck(pairs);
const out:any[]=[];
cases.forEach(([s,ids],i)=>{
  const m=r?.results?.[i];
  out.push({sentence:s,facts:ids,label:m?.label,score:m?.score,raw:m?.raw});
  console.log(ids.join('+'), m?.label, m?.score, m?.raw, '|', s.slice(0,60));
});
writeFileSync('scripts/v18-recheck5.json',JSON.stringify(out,null,1));
process.exit(0);
