import { readFileSync, writeFileSync } from 'fs';
const rej = JSON.parse(readFileSync('scripts/v14ckpt-b-rejections.json','utf8'));
const sources = JSON.parse(readFileSync('scripts/v14ckpt-sources.json','utf8'));
const absent = rej.filter((r:any)=>r.reason==='extract_absent');
const fvMod:any = await import('../lib/agent/fact-verifier');
const fv = fvMod.default ?? fvMod;
let rec=0, fail=0;
const failed:string[]=[];
for (const r of absent) {
  const src = sources.find((s:any)=>s.srcRef===r.srcRef);
  if (!src) { fail++; continue; }
  const pieces = fv.sliceExtractPieces(r.extract, src.text);
  if (pieces) rec++;
  else { fail++; failed.push(r.fait.slice(0,70)); }
}
writeFileSync('scripts/recover-result.json', JSON.stringify({recovered:rec, total:absent.length, stillAbsent:fail, failed},null,1));
console.log('RECOVERED', rec, '/', absent.length);
