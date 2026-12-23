/**
 * Kingdom Tower + new-government per-passage replay — standalone, incremental
 * writes, correct p_yes parsing from raw (score is max(p_yes,p_no), NOT p_yes).
 */
import { writeFileSync, readFileSync } from 'node:fs';

async function main() {
  const { prisma } = await import('../lib/db');
  const { minicheckCheck } = await import('../lib/quant/minicheck-client');
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
  const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];
  const src2id = topSourceIds[1];
  const rows = await prisma.sourceChunk.findMany({ where: { sourceId: src2id }, orderBy: { chunkIndex: 'asc' }, select: { content: true } });
  const src2text = rows.map((r: any) => r.content).join('\n');
  console.log(`SRC-2 (${src2id}) full text: ${src2text.length} chars`);
  writeFileSync('scripts/mc-replay-src2-text.txt', src2text);

  const pYes = (r: any) => { const m = String(r?.raw ?? '').match(/p_yes=([0-9.]+)/); return m ? parseFloat(m[1]) : null; };
  const { topPassages } = await import('../lib/agent/passage-retrieval');
  const cases = [
    { name: 'kingdom-tower', claim: 'Houthi projectiles struck Riyadh\'s Kingdom Tower on December 9.', probe: 'struck Riyadh' },
    { name: 'new-government', claim: 'Israel\'s new government rejects the route toward Palestinian statehood.', probe: 'still rejects' },
  ];
  const report: any = { src2len: src2text.length, cases: [] };
  for (const c of cases) {
    const passages = await topPassages(src2text, c.claim, { maxPassages: 3, maxChars: 1000 });
    const entry: any = { name: c.name, claim: c.claim, passages: [] };
    for (let pi = 0; pi < passages.length; pi++) {
      const p = passages[pi];
      const mc = await minicheckCheck([{ claim: c.claim, document: p.text }]);
      const r = mc?.results?.[0];
      entry.passages.push({ rank: pi + 1, approxOffset: p.approxOffset, documentSent: p.text, p_yes: pYes(r), verdict: r?.label ?? 'FAIL' });
      console.log(`${c.name} passage ${pi + 1}: verdict ${r?.label} p_yes ${pYes(r)} offset ${p.approxOffset}`);
      writeFileSync('scripts/mc-replay-kt-report.json', JSON.stringify(report, null, 1));
    }
    const at = src2text.indexOf(c.probe);
    if (at >= 0) {
      const win = src2text.slice(Math.max(0, at - 300), at + 500);
      const mc = await minicheckCheck([{ claim: c.claim, document: win }]);
      entry.knownSupportWindow = { offset: at, documentSent: win, p_yes: pYes(mc?.results?.[0]), verdict: mc?.results?.[0]?.label ?? 'FAIL' };
      console.log(`${c.name} KNOWN-SUPPORT window @${at}: verdict ${mc?.results?.[0]?.label} p_yes ${pYes(mc?.results?.[0])}`);
    } else {
      entry.knownSupportWindow = null;
      console.log(`${c.name}: probe '${c.probe}' NOT FOUND in full text`);
    }
    report.cases.push(entry);
    writeFileSync('scripts/mc-replay-kt-report.json', JSON.stringify(report, null, 1));
  }
  console.log('report written');
  process.exit(0);
}
main().catch(e => { console.error('fatal:', e); process.exit(1); });
