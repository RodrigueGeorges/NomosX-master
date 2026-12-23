import { writeFileSync, readFileSync } from 'fs';
async function main() {
  const dbMod: any = await import('../lib/db');
  const prisma = dbMod.prisma ?? dbMod.default?.prisma;
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json','utf8'));
  const ids = frozen.frozenContext.topSourceIds ?? [];
  const out:any = {};
  for (const id of ids.slice(0,15)) {
    try {
      const rec:any = await prisma.source.findUnique({ where: { id } });
      if (rec) out[id.slice(0,70)] = Object.fromEntries(Object.entries(rec).filter(([k,v])=>/date|year|venue|type|publish/i.test(k)).map(([k,v])=>[k,String(v).slice(0,80)]));
    } catch(e:any) { out[id.slice(0,40)] = {error: e.message?.slice(0,80)}; }
  }
  writeFileSync('scripts/pubdates.json', JSON.stringify(out,null,1));
  console.log('written');
}
main().then(()=>process.exit(0)).catch(e=>{console.error('ERR',e.message?.slice(0,200));process.exit(1)});
