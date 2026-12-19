const { pipeline } = await import('@huggingface/transformers');
const pipe = await pipeline('text-classification', 'Xenova/nli-deberta-v3-base', { dtype: 'q8' } as any);

const cases: Array<[string, string, string]> = [
  ['The moon is a rocky body with a cratered surface.', 'The moon is made of cheese.', 'contradiction'],
  ['Paris has been the capital of France for centuries.', 'Paris is the capital of France.', 'entailment'],
  ['Einstein developed the theory of relativity in physics.', 'Einstein invented the telephone.', 'neutral'],
];
for (const [premise, hypo, expected] of cases) {
  const input = premise + ' [SEP] ' + hypo;
  for (const topk of [null, 3] as const) {
    try {
      const r = await pipe(input, { topk } as any);
      const arr = Array.isArray(r) ? r : [r];
      const summary = arr.map((x: any) => `${x.label}:${x.score?.toFixed(3)}`).join(' ');
      console.log(`topk=${topk} attendu=${expected} → ${summary}`);
    } catch (e) { console.log(`topk=${topk} err`, (e as Error).message.slice(0, 60)); }
  }
}
process.exit(0);
