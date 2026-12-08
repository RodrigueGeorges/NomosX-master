"""NomosX GPU serverless service (Modal, L4, scale-to-zero) — max-power program step 1+2.

ONE service, TWO endpoints sharing the same warm GPU:
  /embed  — nemotron-3.5-embed-1b bf16 (native GPU speed, ~50-100ms/query),
            full 2048 dims available (truncation is the caller's choice until
            the halfvec migration lands), query:/passage: protocol identical to NIM.
  /rerank — llama-nemotron-rerank-1b-v2 (OpenMDW-1.1, commercial OK, 26 langues),
            cross-encoder logit scores for (query, passage) pairs, batched.

Cost model: woken at pipeline run start (already wired in pipeline-init.ts),
warm a few minutes per run — cents/run. scale_to_zero when idle.

Deploy: modal deploy services/gpu/modal_app.py  (requires Modal account + token)
"""
import modal

app = modal.App('nomosx-gpu-retrieval')

image = (
    modal.Image.debian_slim(python_version='3.12')
    .pip_install('torch==2.5.1', 'transformers==5.27.0', 'numpy', 'fastapi', 'safetensors')
    .env({'HF_HOME': '/cache/hf'})
)

vol = modal.Volume.from_name('nomosx-hf-cache', create_if_missing=True)

GPU = 'L4'
EMBED_ID = 'nvidia/Nemotron-3.5-Embed-1B-BF16'
RERANK_ID = 'nvidia/llama-nemotron-rerank-1b-v2'


@app.cls(gpu=GPU, image=image, volumes={'/cache/hf': vol}, scaledown_window=300)
class Retrieval:
    @modal.enter()
    def load(self):
        import torch
        from transformers import AutoTokenizer, AutoModel, AutoModelForSequenceClassification
        self.emb_tok = AutoTokenizer.from_pretrained(EMBED_ID)
        # bf16 is the native GPU path — full model, text input only at runtime
        self.emb = AutoModel.from_pretrained(EMBED_ID, torch_dtype=torch.bfloat16, trust_remote_code=True).cuda().eval()
        self.rk_tok = AutoTokenizer.from_pretrained(RERANK_ID)
        self.rk = AutoModelForSequenceClassification.from_pretrained(RERANK_ID, torch_dtype=torch.bfloat16, trust_remote_code=True).cuda().eval()

    def _embed(self, texts, prefix):
        import torch
        out = []
        for tx in texts:
            inp = self.emb_tok(prefix + ' ' + tx, return_tensors='pt', truncation=True, max_length=2048).to('cuda')
            with torch.no_grad():
                h = self.emb(**inp).last_hidden_state[0]
            mask = inp['attention_mask'][0].bool()
            v = h[mask].mean(dim=0).float()
            out.append((v / v.norm()).cpu().numpy().tolist())
        return out

    @modal.method()
    def embed(self, texts: list, input_type: str = 'query', dims: int = 1536):
        # dims: 1536 trunc+renorm (current store) or 2048 full (post-halfvec)
        import numpy as np
        prefix = 'query:' if input_type in ('query', 'search_query') else 'passage:'
        vecs = self._embed([str(t)[:8000] for t in texts][:32], prefix)
        out = []
        for v in vecs:
            a = np.array(v[:dims], dtype=np.float32)
            n = float(np.linalg.norm(a))
            out.append((a / n if n > 0 else a).tolist())
        return {'embeddings': out}

    @modal.method()
    def rerank(self, query: str, passages: list):
        import torch
        pairs = [[query, str(p)[:6000]] for p in passages[:200]]
        scores = []
        B = 32
        for i in range(0, len(pairs), B):
            batch = pairs[i:i + B]
            inp = self.rk_tok(batch, padding=True, truncation=True, max_length=1024, return_tensors='pt').to('cuda')
            with torch.no_grad():
                logits = self.rk(**inp).logits
            scores.extend(logits.squeeze(-1).float().cpu().numpy().tolist())
        return {'scores': scores}


@app.function(image=image)
@modal.web_endpoint(method='POST')
def embed(body: dict):
    r = Retrieval()
    return r.embed.remote(body.get('texts', []), body.get('input_type', 'query'), body.get('dims', 1536))


@app.function(image=image)
@modal.web_endpoint(method='POST')
def rerank(body: dict):
    r = Retrieval()
    return r.rerank.remote(body.get('query', ''), body.get('passages', []))
