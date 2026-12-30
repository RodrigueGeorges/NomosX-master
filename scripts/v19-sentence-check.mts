import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const base: any[] = JSON.parse(readFileSync('scripts/v19-base.json', 'utf8'));
const cases: [string,string[],string][] = [
 ["It already had a mutual-defence pact with Pakistan, signed in September 2025",["F233","F234"],"src [10] Al Jazeera/Reuters 17 Sep 2025"],
 ["An armed attack on one party counts as an attack on all three",["F142","F140","F102"],"src [2] SPA 7 Aug 2026"],
 ["The three states activated it on 5 October",["F237"],"src [1] Policy Note 168 Fig.1"],
 ["Pakistan has since announced a troop deployment to Saudi Arabia, but has said its forces will not cross into Yemen",["F235","F236"],"src [11] Al Jazeera 30 Nov 2026"],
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
out.push({sentence:"A Saudi source told AFP that normalization was not part of the signed deal",facts:[],src:"src [12] ToI/AFP — PAGE INACCESSIBLE (403), no fact created",label:"unverifiable",score:null,raw:"source not retrievable"});
writeFileSync('scripts/v19-sentence-results.json',JSON.stringify(out,null,1));
process.exit(0);
