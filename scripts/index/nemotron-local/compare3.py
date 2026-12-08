"""v3 (2026-12-08): text-only loading with REMAPPED keys (strip 'language_model.'
prefix) — the direct Ministral3Model.from_pretrained leaves embed_tokens random
(measured cos ~0.00). Manual state_dict remap fixes weight loading.
Measures: 5-reference self-check vectors (saved to reference-vectors.json for the
/embed service), query parity+latency FIRST (eliminatory), doc parity on 20,
peak RAM. fp32 throughout (native SIMD on CPU).
"""
import json, os, sys, time, threading, glob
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

REFERENCE_TEXTS = [
    "monetary policy inflation eurozone",
    "politique monétaire inflation zone euro",
    "climate change carbon pricing mechanisms",
    "european defense strategic autonomy",
    "artificial intelligence regulation",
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
    import transformers
    from transformers import AutoTokenizer, AutoConfig
    mid = 'nvidia/Nemotron-3.5-Embed-1B-BF16'
    key = env_key('NVIDIA_API_KEY')
    ram = RamMeter()
    with ram:
        log(f"torch {torch.__version__} threads={torch.get_num_threads()}")
        tok = AutoTokenizer.from_pretrained(mid)
        cfg = AutoConfig.from_pretrained(mid, trust_remote_code=True)
        tcfg = cfg.text_config
        arch = getattr(tcfg, 'architectures', [None])[0] or 'Ministral3Model'
        cls = getattr(transformers, arch)
        log(f"instantiating {arch} (random init) then remapping checkpoint keys")
        model = cls(tcfg)
        # manual remap: strip 'language_model.' prefix from checkpoint keys
        idxf = glob.glob(os.path.expanduser(
            '~/.cache/huggingface/hub/models--nvidia--Nemotron-3.5-Embed-1B-BF16/snapshots/*/model.safetensors.index.json'))[0]
        weight_map = json.load(open(idxf))['weight_map']
        shard_dir = os.path.dirname(idxf)
        from safetensors import safe_open
        # param-by-param copy — building a full fp32 state dict alongside the
        # fp32 model doubles peak RAM and OOMs (measured). copy_ converts dtype.
        params = dict(model.named_parameters())
        loaded, missing = 0, []
        with torch.no_grad():
            for sh in sorted(set(weight_map.values())):
                with safe_open(os.path.join(shard_dir, sh), framework='pt') as f:
                    for k in f.keys():
                        if not k.startswith('language_model.'):
                            continue
                        name = k[len('language_model.'):]
                        if name in params:
                            params[name].copy_(f.get_tensor(k))
                            loaded += 1
        missing = [n for n, p in params.items() if 'lm_head' not in n and n not in
                   {k[len('language_model.'):] for kk in [weight_map] for k in kk if k.startswith('language_model.')}]
        log(f"remap done — {loaded} params copied, missing={len(missing)}")
        if missing:
            log(f"CRITICAL missing params: {missing[:6]} — parity impossible, abort")
            sys.exit(4)
        model.eval()
        log(f"peak RAM after load: {ram.peak:.2f} GB dtype={next(model.parameters()).dtype}")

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

        result = {'load_mode': f'rekeyed-text-only:{arch}:fp32'}
        # ---- 5-reference self-check (the /embed startup mechanism) ----
        if key:
            nimref = nim_embed(REFERENCE_TEXTS, key, 'query')
            json.dump({'texts': REFERENCE_TEXTS, 'embeddings': nimref},
                      open('reference-vectors.json', 'w'))
            local = embed(REFERENCE_TEXTS, 'query:')
            sims = [float(np.dot(norm1536(nimref[i]), norm1536(local[i]))) for i in range(5)]
            result['selfcheck'] = {'min': min(sims), 'mean': float(np.mean(sims)), 'pass': all(s >= 0.99 for s in sims)}
            log(f"selfcheck sims {['%.4f' % s for s in sims]} pass={result['selfcheck']['pass']}")
        # ---- query parity + latency FIRST ----
        qsims, qlat = [], []
        if key:
            nimq = nim_embed(QUERIES, key, 'query')
            for i in range(0, len(QUERIES), 4):
                t = time.time()
                vecs = embed(QUERIES[i:i+4], 'query:')
                qlat.append((time.time() - t) / len(vecs))
                for j, v in enumerate(vecs):
                    qsims.append(float(np.dot(norm1536(nimq[i+j]), norm1536(v))))
        qsims = np.array(qsims) if qsims else np.array([0.0])
        result['queries'] = {'min': float(qsims.min()), 'mean': float(qsims.mean()),
                             'pass99': float((qsims >= 0.99).mean()),
                             'lat_per_query': float(np.mean(qlat)) if qlat else None}
        log(f"queries mean cos {float(qsims.mean()):.4f} lat {result['queries']['lat_per_query']}")
        json.dump(result, open('compare3-partial.json', 'w'), indent=1)  # checkpoint after the eliminatory criterion
        # ---- doc parity on 20 (remap validation) ----
        rows = json.load(open('sample100.json', encoding='utf-8'))[:20]
        batch = [f"{r['title']}\n\n{r['abstract']}".strip()[:2000] or ' ' for r in rows]
        dsims, dlat = [], []
        for i in range(0, len(batch), 5):
            t = time.time()
            vecs = embed(batch[i:i+5], 'passage:')
            dlat.append((time.time() - t) / len(vecs))
            for j, v in enumerate(vecs):
                dsims.append(float(np.dot(norm1536(rows[i+j]['embedding']), norm1536(v))))
        dsims = np.array(dsims)
        result['docs'] = {'min': float(dsims.min()), 'mean': float(dsims.mean()),
                          'pass99': float((dsims >= 0.99).mean()), 'lat_per_doc': float(np.mean(dlat))}
        result['peak_ram_gb'] = round(ram.peak, 2)
        json.dump(result, open('compare3-result.json', 'w'), indent=1)
        log('RESULT ' + json.dumps(result))

main()
