import { readFileSync } from 'node:fs';
const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];
const { fullTextFromChunks } = await import('../lib/agent/minicheck-verification');
for (const srcRef of [1, 2]) {
  const srcId = topSourceIds[srcRef - 1];
  const chunked = await fullTextFromChunks(srcId).catch(() => null);
  const reading = (frozen.frozenContext.readings ?? []).find((r: any) => r.sourceId === srcId);
  const text = (chunked && chunked.length > 200) ? chunked : String(reading?.extractedText ?? '');
  console.log(`── SRC-${srcRef} (${text.length} chars) ──`);
  // search key fragments
  for (const pat of srcRef === 1 ? ['mandatory', 'sign onto', 'should sign', 'sign the'] : ['Jeddah', 'pipeline', 'Kingdom Tower', 'infrastructure']) {
    const idx = text.toLowerCase().indexOf(pat.toLowerCase());
    if (idx >= 0) console.log(`  [${pat}] @${idx}: …${text.slice(Math.max(0, idx - 120), idx + 180).replace(/\n/g, ' ')}…`);
    else console.log(`  [${pat}] ABSENT`);
  }
}
process.exit(0);
