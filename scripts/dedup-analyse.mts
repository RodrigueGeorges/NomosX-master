/** Post-assembly cleanup: near-duplicate analyse sentences are drafting
 *  redundancy — deterministic containment dedup, then re-assembly. Removal
 *  never invalidates verification (sentences are byte-identical). */
import { readFileSync, writeFileSync } from 'fs';
const sentences = JSON.parse(readFileSync('scripts/v15ckpt-c-validated-sentences.json','utf8'));
const norm = (s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').split(' ').filter(w=>w.length>2);
const out:any[]=[]; const removed:any[]=[];
for (const s of sentences) {
  if (s.type!=='analyse') { out.push(s); continue; }
  const st=new Set(norm(s.texte));
  let dup=false;
  for (const k of out.filter(x=>x.type==='analyse')) {
    const kt=new Set(norm(k.texte));
    const inter=[...st].filter(t=>kt.has(t)).length;
    if (inter/Math.min(st.size,kt.size)>=0.7){dup=true;break}
  }
  if(dup)removed.push(s);else out.push(s);
}
console.log('removed duplicate analyses:',removed.length);
removed.forEach(r=>console.log(' -',r.texte.slice(0,90)));
// re-assemble
const bySection=new Map();
for(const s of out){if(!bySection.has(s.section))bySection.set(s.section,[]);bySection.get(s.section).push(s)}
const parts:string[]=[];
for(const [title,items] of bySection){
  parts.push(`\n## ${title}\n`);
  for(const s of items){
    if(s.type==='fait')parts.push(`${s.texte} [${s.id}]`);
    else parts.push(`*NomosX analysis:* ${s.texte}`);
  }
}
writeFileSync('scripts/v15-note-draft.md',parts.join('\n\n'));
writeFileSync('scripts/v15ckpt-c-validated-deduped.json',JSON.stringify(out,null,1));
console.log('note re-assembled:',out.length,'sentences');
