import { readFileSync } from 'fs';
const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];
const readings = frozen.frozenContext.readings ?? [];
const { fullTextFromChunks } = await import('../lib/agent/minicheck-verification');
console.log('sources:', topSourceIds.length);
for (let i = 0; i < topSourceIds.length; i++) {
  const srcId = topSourceIds[i];
  const chunked = await fullTextFromChunks(srcId).catch(() => '');
  const reading = readings.find((r: any) => r.sourceId === srcId);
  const rt = String(reading?.extractedText ?? '');
  const ch = chunked ?? ""; const best = ch.length > rt.length ? ch : rt;
  const words = best.split(/\s+/).filter(Boolean).length;
  console.log(`SRC-${i + 1}: chunked=${ch.length} reading=${rt.length} best=${best.length}chars ${words}words quota=${Math.max(5, Math.min(30, Math.round(words / 100)))} type=${reading?.sourceType ?? '?'}`);
}
