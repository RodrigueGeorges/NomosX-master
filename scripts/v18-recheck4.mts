import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const base: any[] = JSON.parse(readFileSync('scripts/v18-base.json', 'utf8'));
const cases: [string,string][] = [
 ["The UAE and Bahrain signed on 15 September 2020","F229"],
 ["Morocco established official ties with Israel in December 2020","F230"],
 ["Sudan signed an Accords declaration in January 2021","F231"],
 ["They largely left the Palestinian question aside","F232"],
];
const pairs = cases.map(([s,id]) => {
  const f = base.find(x=>x.id===id)!;
  return { claim: s, document: `${f.context ?? ''} ${f.extract}`.slice(0,1400) };
});
const r = await minicheckCheck(pairs);
const out:any[]=[];
cases.forEach(([s,id],i)=>{
  const m=r?.results?.[i];
  out.push({sentence:s,fact:id,label:m?.label,score:m?.score,raw:m?.raw});
  console.log(id, m?.label, m?.score, m?.raw, '|', s.slice(0,60));
});
writeFileSync('scripts/v18-recheck4.json',JSON.stringify(out,null,1));
process.exit(0);
