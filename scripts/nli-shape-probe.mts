const { pipeline } = await import('@huggingface/transformers');
const pipe = await pipeline('text-classification', 'Xenova/nli-deberta-v3-base', { dtype: 'q8' } as any);
const input = 'Paris has been the capital of France for centuries. [SEP] Paris is the capital of France.';
for (const opt of [{ topk: null }, { topk: 3 }, {}] as const) {
  const r = await pipe(input, opt as any);
  console.log(JSON.stringify(opt), '→ raw:', JSON.stringify(r).slice(0, 400));
}
process.exit(0);
