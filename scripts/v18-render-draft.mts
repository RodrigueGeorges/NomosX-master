import { readFileSync, writeFileSync } from 'fs';
const note = readFileSync('scripts/v18-note.md', 'utf8');

function inline(s: string): string {
  return s
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/"([^"]+)"/g, '“$1”');
}

const lines = note.split('\n');
const html: string[] = [];
let inList = false, listTag = 'ul', inTable = false, inSources = false;
const closeBlocks = () => {
  if (inList) { html.push(`</${listTag}>`); inList = false; }
  if (inTable) { html.push('</table></div>'); inTable = false; }
};

for (const raw of lines) {
  const l = raw.trimEnd();
  const t = l.trim();
  if (/^## Sources/.test(t)) { closeBlocks(); inSources = true; html.push('<h2>Sources</h2>'); continue; }
  if (inSources) {
    const m = t.match(/^(\d+)\.\s+(.*)$/);
    if (m) {
      let body = m[2];
      body = body.replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2">$1</a>');
      // bare URLs -> links
      body = body.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
      body = body.replace(/\*([^*]+)\*/g, '<em>$1</em>');
      html.push(`<p class="src"><span class="srcn">[${m[1]}]</span> ${body}</p>`);
      continue;
    }
    if (t === '') continue;
    inSources = false;
  }
  if (/^#{1,3}\s/.test(t)) { closeBlocks(); const lv = t.match(/^#+/)[0].length; html.push(`<h${lv}>${inline(t.replace(/^#+\s*/, ''))}</h${lv}>`); continue; }
  if (/^\|/.test(t)) {
    if (!inTable) { closeBlocks(); html.push('<div class="tw"><table>'); inTable = true; }
    const cells = t.split('|').slice(1, -1).map(c => c.trim());
    if (cells.every(c => /^:?-{2,}:?$/.test(c))) continue;
    const tag = html[html.length - 1]?.includes('<tr>') && !html[html.length-1].includes('</tr>') ? 'td' : 'th';
    // simpler: first row = th
    const isFirst = !html.slice(-3).join('').includes('<tr>');
    html.push(`<tr>${cells.map(c => `<${isFirst ? 'th' : 'td'}>${inline(c)}</${isFirst ? 'th' : 'td'}>`).join('')}</tr>`);
    continue;
  }
  if (inTable) { html.push('</table></div>'); inTable = false; }
  if (/^[-*]\s/.test(t)) {
    if (!inList || listTag !== 'ul') { closeBlocks(); html.push('<ul>'); inList = true; listTag = 'ul'; }
    html.push(`<li>${inline(t.replace(/^[-*]\s*/, ''))}</li>`);
    continue;
  }
  if (/^\d+\.\s/.test(t)) {
    if (!inList || listTag !== 'ol') { closeBlocks(); html.push('<ol class="tests">'); inList = true; listTag = 'ol'; }
    html.push(`<li>${inline(t.replace(/^\d+\.\s*/, ''))}</li>`);
    continue;
  }
  if (inList) { html.push(`</${listTag}>`); inList = false; }
  if (t === '') continue;
  html.push(`<p>${inline(t)}</p>`);
}
closeBlocks();

const page = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NomosX — Riyadh Is Building Its Security Without Israel (draft)</title>
<style>
body{font-family:Georgia,'Times New Roman',serif;max-width:720px;margin:0 auto;padding:2rem 1.2rem;color:#1a1a1a;line-height:1.6;background:#fff}
h1{font-size:1.6rem;line-height:1.25}h2{font-size:1.15rem;margin-top:2rem;border-bottom:1px solid #ccc;padding-bottom:.3rem}
p{margin:.7rem 0}ul,ol{padding-left:1.4rem}li{margin:.4rem 0}
.tw{overflow-x:auto}
table{border-collapse:collapse;width:100%;margin:1rem 0;font-size:.92rem;min-width:520px}
th,td{border:1px solid #bbb;padding:.45rem .6rem;text-align:left;vertical-align:top;overflow-wrap:anywhere}
th{background:#f2f2f2}
.src{font-size:.85rem;color:#333;overflow-wrap:anywhere}.srcn{color:#666}
a{color:#0645ad;overflow-wrap:anywhere;word-break:break-word}
.banner{background:#fff8e1;border:1px solid #e0c060;padding:.5rem .8rem;font-size:.8rem;margin-bottom:1.5rem;border-radius:4px}
@media (max-width:480px){
body{padding:1.2rem .8rem;font-size:.95rem}
table{font-size:.8rem;min-width:0}
th,td{padding:.35rem .4rem}
.src{font-size:.78rem}
h1{font-size:1.3rem}
}
</style></head><body>
<div class="banner">DRAFT — not published. NomosX v18 verification copy, 29 December 2026.</div>
${html.join('\n')}
</body></html>`;
writeFileSync('scripts/v18-draft.html', page);
console.log('written', page.length);
