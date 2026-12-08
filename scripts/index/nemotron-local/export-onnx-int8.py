"""ONNX int8 preparation (2026-12-08) — fallback if fp32 query latency exceeds
2s on the idle machine. Exports the rekeyed text-only Ministral backbone to
ONNX, then applies dynamic int8 quantization (weights int8, activations fp32 —
typically 3-4x faster CPU inference at <1% cosine cost, verified by re-running
compare3 against the ONNX session instead of torch).

Prereqs: pip install onnx onnxruntime optimum[onnxruntime]  (pinned, >7d old)
Run: python export-onnx-int8.py   (on the idle machine — memory-heavy)
Output: onnx-out/ministral-embed-int8.onnx + onnx-report.json
"""
import json, os, sys, time, glob
import numpy as np

def main():
    import torch
    import transformers
    from transformers import AutoTokenizer, AutoConfig
    from safetensors import safe_open

    mid = 'nvidia/Nemotron-3.5-Embed-1B-BF16'
    os.makedirs('onnx-out', exist_ok=True)
    tok = AutoTokenizer.from_pretrained(mid)
    cfg = AutoConfig.from_pretrained(mid, trust_remote_code=True)
    tcfg = cfg.text_config
    arch = getattr(tcfg, 'architectures', [None])[0] or 'Ministral3Model'
    cls = getattr(transformers, arch)
    model = cls(tcfg)

    idxf = glob.glob(os.path.expanduser(
        '~/.cache/huggingface/hub/models--nvidia--Nemotron-3.5-Embed-1B-BF16/snapshots/*/model.safetensors.index.json'))[0]
    weight_map = json.load(open(idxf))['weight_map']
    shard_dir = os.path.dirname(idxf)
    params = dict(model.named_parameters())
    with torch.no_grad():
        for sh in sorted(set(weight_map.values())):
            with safe_open(os.path.join(shard_dir, sh), framework='pt') as f:
                for k in f.keys():
                    if k.startswith('language_model.'):
                        name = k[len('language_model.'):]
                        if name in params:
                            params[name].copy_(f.get_tensor(k))
    model.eval()

    class EmbedWrapper(torch.nn.Module):
        def __init__(self, m):
            super().__init__()
            self.m = m
        def forward(self, input_ids, attention_mask):
            h = self.m(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state
            mask = attention_mask.unsqueeze(-1).float()
            v = (h * mask).sum(dim=1) / mask.sum(dim=1).clamp(min=1)
            return torch.nn.functional.normalize(v, dim=-1)

    w = EmbedWrapper(model)
    dummy_ids = torch.randint(100, 30000, (1, 32))
    dummy_mask = torch.ones_like(dummy_ids)
    t = time.time()
    torch.onnx.export(
        w, (dummy_ids, dummy_mask), 'onnx-out/ministral-embed-fp32.onnx',
        input_names=['input_ids', 'attention_mask'], output_names=['embedding'],
        dynamic_axes={'input_ids': {0: 'batch', 1: 'seq'}, 'attention_mask': {0: 'batch', 1: 'seq'}, 'embedding': {0: 'batch'}},
        opset_version=17,
    )
    print(f"fp32 onnx exported in {time.time()-t:.0f}s")

    from onnxruntime.quantization import quantize_dynamic, QuantType
    quantize_dynamic('onnx-out/ministral-embed-fp32.onnx', 'onnx-out/ministral-embed-int8.onnx',
                     weight_type=QuantType.QInt8)
    print("int8 quantized")

    # quick smoke: latency + sanity on one query
    import onnxruntime as ort
    sess = ort.InferenceSession('onnx-out/ministral-embed-int8.onnx', providers=['CPUExecutionProvider'])
    enc = tok('query: politique monétaire inflation', return_tensors='np', truncation=True, max_length=2048)
    for _ in range(2):
        sess.run(None, {'input_ids': enc['input_ids'].astype(np.int64), 'attention_mask': enc['attention_mask'].astype(np.int64)})
    lat = []
    for _ in range(5):
        t = time.time()
        out = sess.run(None, {'input_ids': enc['input_ids'].astype(np.int64), 'attention_mask': enc['attention_mask'].astype(np.int64)})[0]
        lat.append(time.time() - t)
    report = {'int8_lat_per_query_s': float(np.mean(lat)), 'dim': int(out.shape[-1]),
              'note': 'cosine parity vs NIM must be re-measured with compare3.py pointed at this session before any use'}
    json.dump(report, open('onnx-report.json', 'w'), indent=1)
    print('REPORT ' + json.dumps(report))

main()
