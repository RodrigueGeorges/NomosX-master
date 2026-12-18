"""NomosX self-hosted nemotron embedding service (Python 3.12).

Serves QUERIES ONLY (input_type=query) — documents never pass through this
service (a document batch exceeds 15s on CPU and would knock the service out
for queries too; documents go through the bounded NIM quota or the weekly
GPU batch with the same weights).

Startup self-check (2026-12-08 spec): encodes the 5 reference texts and
compares against the NIM reference vectors stored in the repo
(reference-vectors.json). If ANY cosine is below 0.99 the service refuses
to serve (503 on /embed) — the TS chain then degrades to bounded NIM, then
keyword-only. Never silently serves a wrong vector space.

Run: uvicorn server:app --host 127.0.0.1 --port 8090
"""
import json, os, time, threading
import numpy as np

MODEL_ID = 'nvidia/Nemotron-3.5-Embed-1B-BF16'
TRUNC_DIMS = 1536
SELF_CHECK_THRESHOLD = 0.99

_state = {
    'model': None, 'tok': None, 'ready': False,
    'refusing': False, 'refuse_reason': '',
    'selfcheck': None,
}


def _norm1536(v):
    a = np.array(v[:TRUNC_DIMS], dtype=np.float32)
    n = np.linalg.norm(a)
    return a / n if n > 0 else a


def _load_model():
    """Text-only loading with remapped keys (strip 'language_model.' prefix).

    Direct Ministral3Model.from_pretrained leaves embed_tokens randomly
    initialized (measured cos ~0.00 vs NIM — the checkpoint namespaces the LM
    weights for the multimodal wrapper). The manual remap loads the real
    weights. fp32: CPU has no bf16 acceleration, fp32 uses native SIMD.
    """
    import torch
    import transformers
    from transformers import AutoTokenizer, AutoConfig
    from safetensors import safe_open
    import glob
    from huggingface_hub import snapshot_download

    path = snapshot_download(MODEL_ID)
    tok = AutoTokenizer.from_pretrained(MODEL_ID)
    cfg = AutoConfig.from_pretrained(MODEL_ID, trust_remote_code=True)
    tcfg = cfg.text_config
    arch = getattr(tcfg, 'architectures', [None])[0] or 'Ministral3Model'
    cls = getattr(transformers, arch)
    model = cls(tcfg)
    idxf = os.path.join(path, 'model.safetensors.index.json')
    # param-by-param copy — building a full fp32 state dict alongside the fp32
    # model doubles peak RAM and OOMs (measured). copy_ converts dtype itself.
    params = dict(model.named_parameters())
    files = []
    if os.path.exists(idxf):
        weight_map = json.load(open(idxf))['weight_map']
        files = sorted(set(weight_map.values()))
    else:
        files = ['model.safetensors']
    loaded = 0
    loaded_names = set()
    with torch.no_grad():
        for sh in files:
            with safe_open(os.path.join(path, sh), framework='pt') as f:
                for k in f.keys():
                    if not k.startswith('language_model.'):
                        continue
                    name = k[len('language_model.'):]
                    if name in params:
                        params[name].copy_(f.get_tensor(k))
                        loaded += 1
                        loaded_names.add(name)
    real_missing = [n for n in params if n not in loaded_names and 'lm_head' not in n]
    if real_missing:
        raise RuntimeError(f'remapped checkpoint incomplete — missing params: {real_missing[:5]}')
    model.eval()
    return model, tok


def _embed_local(texts, prefix):
    import torch
    model, tok = _state['model'], _state['tok']
    out = []
    for tx in texts:
        inp = tok(prefix + ' ' + tx, return_tensors='pt', truncation=True, max_length=2048)
        with torch.no_grad():
            h = model(**inp).last_hidden_state[0]
        mask = inp['attention_mask'][0].bool()
        v = h[mask].mean(dim=0).float()
        out.append((v / v.norm()).numpy())
    return out


def _startup_selfcheck():
    """Encode the reference entries — each with its own input_type prefix
    (query entries validate the runtime path, passage entries the document
    path reused on the weekly GPU batch) — compare to the stored NIM vectors."""
    try:
        ref_path = os.path.join(os.path.dirname(__file__), 'reference-vectors.json')
        entries = json.load(open(ref_path, encoding='utf-8'))['entries']
        sims = []
        for e in entries:
            prefix = 'query:' if e['input_type'] == 'query' else 'passage:'
            local = _embed_local([e['text']], prefix)
            sims.append(float(np.dot(_norm1536(e['embedding']), _norm1536(local[0]))))
        passed = all(s >= SELF_CHECK_THRESHOLD for s in sims)
        _state['selfcheck'] = {'sims': sims, 'min': min(sims), 'pass': passed}
        if not passed:
            _state['refusing'] = True
            _state['refuse_reason'] = f'parity self-check failed — min cosine {min(sims):.4f} < {SELF_CHECK_THRESHOLD}'
    except Exception as e:
        _state['refusing'] = True
        _state['refuse_reason'] = f'self-check error: {type(e).__name__} {str(e)[:120]}'


def _boot():
    # EMBED_DISABLE_MODEL=1 — memory regime (user directive 2026-12-18): the
    # embedding model is a ~1.5GB resident that the 7.6GB host cannot afford
    # alongside the reranker, MiniCheck and the pipeline. Embeddings then come
    # from nemotron-3.5-embed-1b via NIM — same vector space as the corpus,
    # bit-compatible. The reranker (separate boot below) always loads.
    if os.environ.get('EMBED_DISABLE_MODEL') == '1':
        _state['refusing'] = True
        _state['refuse_reason'] = 'embedding model disabled by EMBED_DISABLE_MODEL=1 — embeddings served by NIM nemotron (same vector space); reranker unaffected'
        _state['ready'] = True  # ready to refuse /embed, reranker boots independently
        return
    try:
        model, tok = _load_model()
        _state['model'] = model
        _state['tok'] = tok
        _startup_selfcheck()
        _state['ready'] = True
    except Exception as e:
        _state['refusing'] = True
        _state['refuse_reason'] = f'model load failed: {type(e).__name__} {str(e)[:150]}'
        _state['ready'] = True  # ready to refuse


threading.Thread(target=_boot, daemon=True).start()


# ── Cross-encoder reranker (P0 source-integrity, étape 1) ────────────────
# BAAI/bge-reranker-v2-m3 — Apache-2.0, 568M, multilingual, CPU-capable.
# Commercial use allowed. Scores are sigmoid(logit) in [0,1]; raw logits are
# NOT calibrated across queries ("The Magnitude Mirage") — the consumer must
# threshold via split-conformal calibration, never a fixed cutoff.
RERANK_ID = 'BAAI/bge-reranker-v2-m3'
RERANK_MAX_PAIRS = 32      # one call bounded; CPU batching inside
RERANK_BATCH = 8           # inner batch — 512-token pairs on CPU
_rerank = {'model': None, 'tok': None, 'ready': False, 'error': ''}


def _load_reranker():
    import torch
    from transformers import AutoTokenizer, AutoModelForSequenceClassification
    tok = AutoTokenizer.from_pretrained(RERANK_ID)
    # fp32 on CPU (no bf16 SIMD benefit); XLM-R cross-encoder, single logit head
    model = AutoModelForSequenceClassification.from_pretrained(RERANK_ID).eval()
    return model, tok


def _boot_reranker():
    try:
        model, tok = _load_reranker()
        _rerank['model'] = model
        _rerank['tok'] = tok
    except Exception as e:
        _rerank['error'] = f'{type(e).__name__} {str(e)[:150]}'
    _rerank['ready'] = True   # ready to serve OR to refuse (mode fermé consumer-side)


def _sigmoid(x):
    return 1.0 / (1.0 + float(np.exp(-x)))


def _rerank_pairs(query, docs):
    """Score (query, doc) pairs — cross-encoder joint encoding, max_length 512
    per the étape-1 spec (question + title + full abstract up to 512 tokens)."""
    import torch
    model, tok = _rerank['model'], _rerank['tok']
    out = []
    for i in range(0, len(docs), RERANK_BATCH):
        chunk = docs[i:i + RERANK_BATCH]
        inp = tok([query] * len(chunk), chunk, return_tensors='pt', padding=True,
                  truncation=True, max_length=512)
        with torch.no_grad():
            logits = model(**inp).logits.squeeze(-1)
        if logits.dim() == 0:
            logits = logits.unsqueeze(0)
        out.extend(_sigmoid(x) for x in logits.tolist())
    return out


threading.Thread(target=_boot_reranker, daemon=True).start()

try:
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse
    app = FastAPI()

    @app.get('/healthz')
    async def healthz():
        # Railway healthcheck: passes only when the model is loaded AND the
        # startup parity self-check passed — a service that would serve wrong
        # vectors never enters the load balancer.
        if _state['ready'] and not _state['refusing']:
            return {'status': 'ok'}
        return JSONResponse({'status': 'not-ready', 'reason': _state['refuse_reason']}, status_code=503)

    @app.get('/health')
    async def health():
        return {
            'ready': _state['ready'],
            'refusing': _state['refusing'],
            'reason': _state['refuse_reason'],
            'selfcheck': _state['selfcheck'],
        }


    @app.post('/rerank')
    async def rerank(req: Request):
        """Body: {"query": str, "documents": [str, ...]} (1..32).
        Returns {"scores": [0..1 per document], "model": RERANK_ID}.
        503 while loading or on load failure — the consumer treats
        unavailability as mode fermé (run refuses, no silent bypass)."""
        if not _rerank['ready']:
            return JSONResponse({'error': 'reranker still loading'}, status_code=503)
        if _rerank['error']:
            return JSONResponse({'error': f'reranker unavailable: {_rerank["error"]}'}, status_code=503)
        body = await req.json()
        query = str(body.get('query') or '')
        docs = body.get('documents') or []
        if not query.strip() or not docs or len(docs) > RERANK_MAX_PAIRS:
            return JSONResponse({'error': f'query required; documents must be 1..{RERANK_MAX_PAIRS}'}, status_code=400)
        t0 = time.time()
        scores = _rerank_pairs(query, [str(d)[:4000] for d in docs])
        return {'scores': scores, 'model': RERANK_ID, 'elapsed_ms': int((time.time() - t0) * 1000)}

    @app.get('/rerank-health')
    async def rerank_health():
        return {'ready': _rerank['ready'], 'error': _rerank['error'], 'model': RERANK_ID}

    @app.post('/embed')
    async def embed(req: Request):
        if not _state['ready']:
            return JSONResponse({'error': 'model still loading'}, status_code=503)
        if _state['refusing']:
            return JSONResponse({'error': _state['refuse_reason']}, status_code=503)
        body = await req.json()
        texts = body.get('texts') or []
        input_type = body.get('input_type', 'query')
        allow_docs = os.environ.get('ALLOW_DOCUMENTS') == '1'
        if input_type not in ('query', 'search_query') and not allow_docs:
            # documents are refused by design on the query service — they would
            # stall it for queries. ALLOW_DOCUMENTS=1 reuses the same server for
            # the weekly GPU batch, where documents are the whole point.
            return JSONResponse({'error': 'queries only — documents use bounded NIM or the weekly GPU batch (ALLOW_DOCUMENTS=1 on GPU)'}, status_code=400)
        max_texts = 32 if allow_docs else 8
        if not texts or len(texts) > max_texts:
            return JSONResponse({'error': f'texts must be 1..{max_texts}'}, status_code=400)
        is_doc = input_type not in ('query', 'search_query')
        vecs = _embed_local([str(t)[:8000] for t in texts], 'passage:' if is_doc else 'query:')
        # truncate to 1536 + renorm — exactly the driver's cut, identical to NIM output shape
        out = [_norm1536(v).tolist() for v in vecs]
        return {'embeddings': out}

except ImportError:
    # fastapi not installed yet — the module still exposes _load_model/_startup_selfcheck for tests
    app = None
