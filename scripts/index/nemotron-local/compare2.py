"""Extended parity harness v2 (2026-12-08) per user spec:
(1) doc parity 100 docs + query parity 20 real queries with 'query:' prefix
(2) peak RAM + actual CPU precision
(3) text-only loading attempt (skip vision tower)
Thresholds: cosine>=0.99 docs+queries (eliminatory), <2s/query, >=1 doc/s batch,
RAM fits worker. NIM query vectors are fetched live from the NIM API.
"""
import json, os, sys, time, threading
import numpy as np

def log(m): print(m, flush=True)

def env_key(name):
    for line in open('../../../../.env.local', encoding='utf-8', errors='ignore'):
        if line.startswith(name + '='):
            return line.split('=', 1)[1].strip().strip('"').strip("'")
    return None

class RamMeter:
    def __init__(self): self.peak = 0; self.stop = False
    def __enter__(self):
        def poll():
            import psutil
            p = psutil.Process(os.getpid())
            while not self.stop:
                try: self.peak = max(self.peak, p.memory_info().rss / 1e9)
                except Exception: pass
                time.sleep(0.5)
        self.t = threading.Thread(target=poll, daemon=True); self.t.start()
        return self
    def __exit__(self, *a): self.stop = True

QUERIES = [
    "politique monétaire et inflation en zone euro",
    "european strategic autonomy defense deterrence",
    "climate carbon border adjustment mechanism",
    "santé publique épidémiologie pandémie",
    "artificial intelligence regulation european union",
    "réforme des retraites marché du travail",
    "energy transition electricity grid renewables",
    "china taiwan semiconductor supply chain",
    "french yellow vests protest movement",
    "central bank digital currency eurozone",
    "mercosur trade agreement farmers protest",
    "ukraine reconstruction financing",
    "souveraineté numérique européenne cloud",
    "critical raw materials act lithium",
    "migration pact european union implementation",
    "pacte de stabilité règles budgétaires dette",
    "nuclear energy small modular reactors france",
    "défense européenne production munitions",
    "water scarcity agriculture mediterranean",
    "european sovereignty cloud computing gaia-x",
]

def nim_embed(texts, key, input_type):
    import urllib.request
    out = []
    for i in range(0, len(texts), 20):
        body = json.dumps({
            "model": "nvidia/nemotron-3.5-embed-1b",
            "input": texts[i:i+20],
            "input_type": input_type,
            "encoding_format": "float",
        }).encode()
        req = urllib.request.Request("https://integrate.api.nvidia.com/v1/embeddings",
            data=body, headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=120) as r:
            d = json.loads(r.read())
        out.extend([x['embedding'] for x in sorted(d['data'], key=lambda x: x['index'])])
    return out

def norm1536(v):
    a = np.array(v[:1536], dtype=np.float32)
    return a / np.linalg.norm(a)

def main():
    import torch
    from transformers import AutoTokenizer, AutoModel
    mid = 'nvidia/Nemotron-3.5-Embed-1B-BF16'
    key = env_key('NVIDIA_API_KEY')
    result = {}

    log(f"torch {torch.__version__} cuda={torch.cuda.is_available()} threads={torch.get_num_threads()}")
    tok = AutoTokenizer.from_pretrained(mid)

    # ---- attempt 1: text-only loading (user requirement 3) ----
    model = None; load_mode = None; ram = RamMeter()
    with ram:
        try:
            import transformers
            # try loading only the language model sub-config
            from transformers import AutoConfig
            cfg = AutoConfig.from_pretrained(mid, trust_remote_code=True)
            tcfg = getattr(cfg, 'text_config', None)
            if tcfg is not None:
                arch = getattr(tcfg, 'architectures', [None])[0] or 'Ministral3Model'
                cls = getattr(transformers, arch, None)
                if cls is not None:
                    model = cls.from_pretrained(mid, config=tcfg, torch_dtype=torch.float32)
                    load_mode = f'text-only:{arch}:fp32'
        except Exception as e:
            log(f"text-only load failed: {type(e).__name__} {str(e)[:150]}")
        if model is None:
            try:
                model = AutoModel.from_pretrained(mid, torch_dtype=torch.bfloat16, trust_remote_code=True)
                load_mode = 'full-multimodal:bf16'
            except Exception as e:
                log(f"LOAD-FAIL both modes: {type(e).__name__} {str(e)[:200]}"); sys.exit(3)
        model.eval()
        dtype_used = next(model.parameters()).dtype
        log(f"model loaded mode={load_mode} dtype={dtype_used}")

        def embed(texts, prefix):
            out = []
            for tx in texts:
                inp = tok(prefix + ' ' + tx, return_tensors='pt', truncation=True, max_length=2048)
                with torch.no_grad():
                    h = model(**inp).last_hidden_state[0]
                mask = inp['attention_mask'][0].bool()
                v = h[mask].mean(dim=0).float()
                out.append((v / v.norm()).numpy())
            return out

        # ---- document parity (100) ----
        rows = json.load(open('sample100.json', encoding='utf-8'))
        batch = [f"{r['title']}\n\n{r['abstract']}".strip()[:2000] or ' ' for r in rows]
        dsims, dlat = [], []
        for i in range(0, len(batch), 10):
            t = time.time()
            vecs = embed(batch[i:i+10], 'passage:')
            dlat.append((time.time() - t) / len(vecs))
            for j, v in enumerate(vecs):
                dsims.append(float(np.dot(norm1536(rows[i+j]['embedding']), norm1536(v))))
            log(f"doc batch {i//10+1}/10 mean cos {np.mean(dsims):.4f}")
        dsims = np.array(dsims)

        # ---- query parity (20) — NIM query vectors fetched live ----
        qsims, qlat = [], []
        if key:
            nimq = nim_embed(QUERIES, key, 'query')
            for i in range(0, len(QUERIES), 4):
                t = time.time()
                vecs = embed(QUERIES[i:i+4], 'query:')
                qlat.append((time.time() - t) / len(vecs))
                for j, v in enumerate(vecs):
                    qsims.append(float(np.dot(norm1536(nimq[i+j]), norm1536(v))))
            log(f"query parity done mean cos {np.mean(qsims):.4f}")
        else:
            log('no NVIDIA_API_KEY — query parity skipped')
        qsims = np.array(qsims) if qsims else np.array([0.0])

    result = {
        'load_mode': load_mode, 'dtype': str(dtype_used),
        'peak_ram_gb': round(ram.peak, 2),
        'docs': {'min': float(dsims.min()), 'p10': float(np.percentile(dsims, 10)), 'mean': float(dsims.mean()),
                 'pass99': float((dsims >= 0.99).mean()), 'lat_per_doc': float(np.mean(dlat)), 'docs_per_s': float(1/max(np.mean(dlat), 1e-9))},
        'queries': {'min': float(qsims.min()), 'mean': float(qsims.mean()), 'pass99': float((qsims >= 0.99).mean()),
                    'lat_per_query': float(np.mean(qlat)) if qlat else None},
    }
    json.dump(result, open('compare2-result.json', 'w'), indent=1)
    log('RESULT ' + json.dumps(result))

main()
