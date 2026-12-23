import { readFileSync } from 'node:fs';
const rejections = JSON.parse(readFileSync('scripts/fact-chain-b-rejections.json', 'utf8'));
const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];
const { fullTextFromChunks } = await import('../lib/agent/minicheck-verification');
const ea = rejections.filter((r: any) => r.reason === 'extract_absent').slice(0, 3);
for (const r of ea) {
  const srcId = topSourceIds[r.srcRef - 1];
  const chunked = await fullTextFromChunks(srcId).catch(() => null);
  const reading = (frozen.frozenContext.readings ?? []).find((x: any) => x.sourceId === srcId);
  const text = (chunked && chunked.length > 200) ? chunked : String(reading?.extractedText ?? '');
  const probe = r.extract.slice(0, 50).replace(/[’']/g, "'");
  const normText = text.replace(/[’']/g, "'");
  const idx = normText.indexOf(probe);
  console.log('SRC-' + r.srcRef, 'probe50 found at:', idx, '| text len:', text.length, '| chunked:', (chunked ?? '').length);
  if (idx < 0) {
    // try looser: first 25 chars
    const idx25 = normText.indexOf(probe.slice(0, 25));
    console.log('  probe25 at:', idx25, idx25 >= 0 ? 'context: …' + normText.slice(idx25, idx25 + 120).replace(/\n/g, ' ') + '…' : '');
    console.log('  extract head:', probe.slice(0, 100));
  }
}
process.exit(0);
