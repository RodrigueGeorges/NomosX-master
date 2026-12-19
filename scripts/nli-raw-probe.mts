/** Raw pipeline probe — which input shape makes the DeBERTa NLI model discriminate? */
const { pipeline } = await import('@huggingface/transformers');
const pipe = await pipeline('text-classification', 'Xenova/nli-deberta-v3-base', { quantized: true } as any);

const premise = 'The moon is a rocky body with a cratered surface.';
const hypo = 'The moon is made of cheese.';

for (const [label, input] of [
  ['text/text_pair object', { text: premise, text_pair: hypo }],
  ['concatenated string', premise + ' [SEP] ' + hypo],
  ['array pair', [premise, hypo]],
  ['premise only', premise],
] as const) {
  try {
    const r = await pipe(input as any, { topk: null as any });
    console.log(label, '→', JSON.stringify(r).slice(0, 200));
  } catch (e) { console.log(label, '→ ERR', (e as Error).message.slice(0, 80)); }
}
// second pair for variance check
const p2 = 'Paris has been the capital of France for centuries.';
const h2 = 'Paris is the capital of France.';
try {
  const r = await pipe({ text: p2, text_pair: h2 } as any, { topk: null as any });
  console.log('control entailment pair (text/text_pair) →', JSON.stringify(r).slice(0, 200));
} catch (e) { console.log('control err', (e as Error).message.slice(0, 60)); }
process.exit(0);
