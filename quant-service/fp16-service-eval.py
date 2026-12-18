# fp16 accuracy through the LIVE service endpoint (production path, fixed decode).
import json, urllib.request
pairs = json.load(open('fp32-fp16-pairs.json'))
body = json.dumps({"pairs": [{"document": p["document"][:3000], "claim": p["claim"][:600]} for p in pairs]}).encode()
req = urllib.request.Request("http://localhost:8100/v1/minicheck/check", data=body, headers={"Content-Type": "application/json"})
resp = json.load(urllib.request.urlopen(req, timeout=1200))
out = []
for p, r in zip(pairs, resp["results"]):
    correct = r["label"] == p["gold"]
    out.append({"idx": p["idx"], "gold": p["gold"], "label": r["label"], "correct": correct, "raw": r.get("raw", "")[:10]})
json.dump(out, open("fp16-service-results.json", "w"), indent=1)
n = sum(1 for o in out if o["correct"])
print(f"fp16-service accuracy: {n}/{len(out)}")
for o in out:
    if not o["correct"]:
        print(f"  err idx={o['idx']} gold={o['gold']} got={o['label']} raw={o['raw']!r}")
