# int8 dynamic quantization vs fp16 — same 30 gold pairs.
# fp32 cannot load on this host (died OOM twice, even low_cpu_mem_usage) —
# int8 is the memory-safe reference candidate the user asked to fall back to.
import os, sys, time, json
os.environ.setdefault('HF_HUB_DISABLE_SYMLINKS_WARNING', '1')
import torch
from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

model_id = os.environ.get('MINICHECK_MODEL', 'lytang/MiniCheck-Flan-T5-Large')
t0 = time.time()
print('loading fp16 then quantizing dynamic int8...', flush=True)
tok = AutoTokenizer.from_pretrained(model_id)
model = AutoModelForSeq2SeqLM.from_pretrained(model_id, low_cpu_mem_usage=True, torch_dtype=torch.float32)
# dynamic int8 on Linear layers — the standard CPU deployment quantization
model = torch.quantization.quantize_dynamic(model, {torch.nn.Linear}, dtype=torch.qint8)
model.eval()
print(f'int8 ready in {time.time()-t0:.0f}s', flush=True)

pairs = json.load(open('fp32-fp16-pairs.json'))
out = []
for p in pairs:
    prompt = f"Premise: {p['document'][:3000]}\nHypothesis: {p['claim'][:600]}"
    inp = tok(prompt, return_tensors='pt', truncation=True, max_length=1024)
    with torch.no_grad():
        gen = model.generate(**inp, max_new_tokens=8, do_sample=False)
    seq = gen.sequences[0] if hasattr(gen, "sequences") else gen[0]
    text = tok.decode(seq, skip_special_tokens=True)
    o = text.strip().lower()
    label = 'supported' if o in ('1','yes','supported','true','entailed') else ('not_supported' if o in ('0','no','not supported','false') else 'unclear')
    out.append({'idx': p['idx'], 'gold': p['gold'], 'label': label, 'raw': text})
    print(f"pair {p['idx']}: {text!r} → {label} (gold {p['gold']})", flush=True)
json.dump(out, open('mc-int8-gold30.json', 'w'), indent=1)
print('DONE', flush=True)
