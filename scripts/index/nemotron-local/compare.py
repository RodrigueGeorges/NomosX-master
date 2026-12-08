"""Nemotron-3.5-Embed-1B local-vs-NIM vector parity harness (2026-12-08).

Samples 100 documents already embedded by NIM, embeds them locally with the
downloaded BF16 weights, truncates to 1536 + renormalizes on both sides, and
reports cosine-similarity distribution (pass bar: >= 0.99 per user spec).
Also measures per-request latency and throughput for the weekly-refresh use.
"""
import json, sys, time
import numpy as np

def log(m): print(m, flush=True)

def main():
    rows = json.load(open('sample100.json', encoding='utf-8'))
    log(f"loaded {len(rows)} sampled rows with NIM vectors")

    import torch
    log(f"torch {torch.__version__} cuda={torch.cuda.is_available()}")
    t0 = time.time()
    try:
        from transformers import AutoModel, AutoProcessor, AutoTokenizer
    except Exception as e:
        log(f"IMPORT-FAIL transformers: {e}"); sys.exit(2)

    mid = 'nvidia/Nemotron-3.5-Embed-1B-BF16'
    try:
        tok = AutoTokenizer.from_pretrained(mid)
        model = AutoModel.from_pretrained(mid, torch_dtype=torch.bfloat16, trust_remote_code=True)
        model.eval()
        log(f"model loaded in {time.time()-t0:.0f}s")
    except Exception as e:
        log(f"LOAD-FAIL {type(e).__name__}: {str(e)[:300]}"); sys.exit(3)

    def embed_texts(texts):
        # passage: prefix per model card; mean-pool last hidden state; L2 normalize
        out = []
        for tx in texts:
            inp = tok('passage: ' + tx, return_tensors='pt', truncation=True, max_length=2048)
            with torch.no_grad():
                h = model(**inp).last_hidden_state[0]
            mask = inp['attention_mask'][0].bool()
            vec = h[mask].mean(dim=0).float()
            vec = vec / vec.norm()
            out.append(vec.numpy())
        return np.array(out)

    sims, lat = [], []
    batch = [f"{r['title']}\n\n{r['abstract']}".strip()[:2000] or ' ' for r in rows]
    for i in range(0, len(batch), 10):
        grp = batch[i:i+10]
        t = time.time()
        vecs = embed_texts(grp)
        lat.append((time.time() - t) / len(grp))
        for j, v in enumerate(vecs):
            nim = np.array(rows[i+j]['embedding'][:1536], dtype=np.float32)
            nim = nim / np.linalg.norm(nim)
            loc = v[:1536].astype(np.float32)
            loc = loc / np.linalg.norm(loc)
            sims.append(float(np.dot(nim, loc)))
        log(f"batch {i//10+1}/10 done — running mean cos {np.mean(sims):.4f}")

    sims = np.array(sims)
    log(f"RESULT cosine min={sims.min():.4f} p10={np.percentile(sims,10):.4f} mean={sims.mean():.4f} max={sims.max():.4f}")
    log(f"RESULT pass99={(sims >= 0.99).mean()*100:.0f}% of rows >= 0.99")
    log(f"RESULT latency_per_doc={np.mean(lat):.2f}s throughput={1/max(np.mean(lat),1e-9):.1f}doc/s")
    json.dump({'sims': sims.tolist(), 'lat_per_doc': lat}, open('compare-result.json', 'w'))

main()
