const { pipeline, AutoTokenizer, AutoModelForSequenceClassification } = await import('@huggingface/transformers');

// try output_logits on pipeline first
const pipe = await pipeline('text-classification', 'Xenova/nli-deberta-v3-base', { dtype: 'q8' } as any);
const input = 'Paris has been the capital of France for centuries. [SEP] Paris is the capital of France.';
try {
  const r = await pipe(input, { output_logits: true, topk: null } as any);
  console.log('pipeline output_logits →', JSON.stringify(r).slice(0, 300));
} catch (e) { console.log('pipeline logits err:', (e as Error).message.slice(0, 80)); }

// direct tokenizer+model path — the correct pair encoding
try {
  const tok = await AutoTokenizer.from_pretrained('Xenova/nli-deberta-v3-base');
  const model = await AutoModelForSequenceClassification.from_pretrained('Xenova/nli-deberta-v3-base', { dtype: 'q8' });
  const premise = 'Paris has been the capital of France for centuries.';
  const hypo = 'Paris is the capital of France.';
  const enc = await tok(premise, { text_pair: hypo });
  console.log('tokenizer pair keys:', Object.keys(enc));
  const out = await model(enc);
  const logits = out.logits;
  console.log('logits dims:', logits.dims, 'data:', Array.from(logits.data as Float32Array).map(x => x.toFixed(3)));
  const id2label = (model.config as any).id2label;
  console.log('id2label:', JSON.stringify(id2label));
} catch (e) { console.log('direct err:', (e as Error).message.slice(0, 120)); }
process.exit(0);
