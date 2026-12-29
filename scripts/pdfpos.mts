// extract positioned text from Policy Note 168 page with the timeline (page 3?)
import { readFileSync } from 'fs';
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs' as any).catch(()=>null);
if (!pdfjs) { console.log('no pdfjs'); process.exit(1); }
const data = new Uint8Array(readFileSync('scripts/v17-sources/policynote168.pdf'));
const doc = await (pdfjs as any).getDocument({ data, useSystemFonts: true }).promise;
console.log('pages', doc.numPages);
for (let p = 1; p <= doc.numPages; p++) {
  const page = await doc.getPage(p);
  const tc = await page.getTextContent();
  const items = tc.items.map((it: any) => ({ x: it.transform[4], y: it.transform[5], s: it.str }));
  const hits = items.filter((i:any)=>/FEBRUARY|campaign against|Khamenei|ceasefire|veto|28|10|Houits|Houthi|strike/.test(i.s));
  if (hits.length) {
    console.log('--- page', p);
    // print items sorted by y desc then x, only those near hits' y
    const ys = hits.map((h:any)=>h.y);
    const ymin = Math.min(...ys)-40, ymax = Math.max(...ys)+40;
    const band = items.filter((i:any)=>i.y>=ymin && i.y<=ymax).sort((a:any,b:any)=>b.y-a.y||a.x-b.x);
    let lastY=-1, line='';
    for (const it of band) {
      if (Math.abs(it.y-lastY)>2) { if(line) console.log(lastY.toFixed(0), line); line=''; lastY=it.y; }
      line += it.s+' ';
    }
    if(line) console.log(lastY.toFixed(0), line);
  }
}
process.exit(0);
