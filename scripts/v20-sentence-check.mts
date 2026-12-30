import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const base: any[] = JSON.parse(readFileSync('scripts/v20-base.json', 'utf8'));
const cases: [string,string[],string][] = [
 ["Saudi Arabia and Pakistan had signed a mutual-defence pact in September 2025",["F233"],"src [10] Al Jazeera/Reuters 17 Sep 2025"],
 ["On 7 August 2026 Riyadh concluded a joint defence agreement with Turkey and Pakistan",["F140","F102"],"src [2] SPA 7 Aug 2026"],
 ["The joint defence agreement with Turkey and Pakistan was activated on 5 October",["F237"],"src [1] Policy Note 168 Fig.1"],
 ["The Saudi foreign ministry said in February 2024 that the kingdom would not open ties with Israel until a Palestinian state on the 1967 borders is recognized",["F238"],"src [12] SPA 7 Feb 2024"],
 ["A Saudi source told AFP that normalization was not part of the signed deal",["F239"],"src [13] MEE citing AFP 12 Dec 2026"],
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
cases.forEach(([s,ids,src],i)=>{
  const m=r?.results?.[i];
  out.push({sentence:s,facts:ids,src,label:m?.label,score:m?.score,raw:m?.raw});
  console.log(ids.join('+'), m?.label, m?.score, m?.raw, '|', s.slice(0,70));
});
writeFileSync('scripts/v20-sentence-results.json',JSON.stringify(out,null,1));
process.exit(0);
