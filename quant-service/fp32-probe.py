# fp32 vs fp16 comparison harness — 30 known-answer pairs.
# fp32 must load with low_cpu_mem_usage or the process dies OOM on this host.
import os, sys, time, json
os.environ.setdefault('HF_HUB_DISABLE_SYMLINKS_WARNING', '1')
import torch
from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

model_id = os.environ.get('MINICHECK_MODEL', 'lytang/MiniCheck-Flan-T5-Large')
dtype = sys.argv[1] if len(sys.argv) > 1 else 'fp32'
torch_dtype = torch.float32 if dtype == 'fp32' else torch.float16
t0 = time.time()
print(f'loading {dtype}...', flush=True)
tok = AutoTokenizer.from_pretrained(model_id)
model = AutoModelForSeq2SeqLM.from_pretrained(model_id, low_cpu_mem_usage=True, torch_dtype=torch_dtype).to('cpu')
model.eval()
print(f'loaded in {time.time()-t0:.0f}s', flush=True)

pairs = json.load(open('fp32-fp16-pairs.json'))
out = []
for p in pairs:
    inp = tok(p['document'], p['claim'], return_tensors='pt', truncation=True, max_length=1024)
    with torch.no_grad():
        gen = model.generate(**inp, max_new_tokens=8, return_dict_in_generate=True, output_scores=True)
    text = tok.decode(gen.sequences[0], skip_special_tokens=True)
    logits = gen.scores[0][0].float()
    probs = torch.softmax(logits, dim=-1)
    vocab = tok.get_vocab()
    def tt(t): return t.replace('▁', ' ').strip().lower()
    p1 = sum(float(probs[i]) for t, i in vocab.items() if tt(t) in ('1', 'yes'))
    p0 = sum(float(probs[i]) for t, i in vocab.items() if tt(t) in ('0', 'no'))
    out.append({'idx': p['idx'], 'gold': p['gold'], 'text': text, 'p_sup': round(p1/(p1+p0), 4) if p1+p0 > 0 else None})
    print(f"pair {p['idx']}: {text!r} p_sup={out[-1]['p_sup']}", flush=True)
json.dump(out, open(f'mc-{dtype}-verdicts.json', 'w'), indent=1)
print('DONE', flush=True)
