# Embed service — cost report (2026-12-08)

## Railway pricing basis (usage-based, hobby)
- vCPU: ~$20/vCPU-month equivalent ($0.000463/vCPU-min class billing)
- RAM: ~$10/GB-month equivalent
- Figures below are order-of-magnitude estimates — validate on the first invoice.

## The three service configurations

| Config | Resources | Monthly cost (continuous) | Query latency expectation |
|---|---|---|---|
| fp32 full multimodal | 4 vCPU / 8 GB | ~$160 (4×20 + 8×10) | unknown until measured — bf16 was 10s+/query on loaded machine, fp32 SIMD faster but multimodal overhead included |
| fp32 text-only rekeyed (current) | 4 vCPU / 6 GB | ~$140 | the measurement target — queries are short, plausible 1-4s range on 4 vCPU |
| int8 ONNX (fallback if p95>2s) | 2 vCPU / 3 GB | ~$50 | typically 3-4× faster than fp32 — the config most likely to pass <2s at lowest cost |

Key insight: int8 is not just the fallback — if it passes parity it is strictly
dominant (cheaper AND faster). The fp32 measurement exists to establish the
parity reference and the latency curve, not to be the production config.

## Postgres RAM vs HNSW index
- HNSW index size: 5.0 GB on disk (measured, 1.2M+ vectors at 1536 dims).
- Neon Postgres shared buffers cache: the index does NOT need to fit in RAM —
  HNSW traversal reads only O(log N) graph nodes per query (~few MB per query).
- Measured p95 dense: 862ms INCLUDING the embedding API round-trip — the index
  is not the bottleneck even cold. Warm cache brings graph traversal to ms.
- No Postgres RAM upgrade needed for the index itself; the contention observed
  during bench was shard bulk-writes, which end with the backbone.

## Serverless GPU comparison (weekly document batch)
- L4 ~$0.75-0.80/h, per-second billing: 10-20k docs at 10-20 docs/s = 20-30 min = under $0.50/week.
- Query-time GPU: ruled out for cost except via wake-at-run-start (already wired).

## Decision-relevant totals
- Continuous embed service (int8, likeliest production): ~$50/month
- vs NIM query embedding at current usage: marginal cost already paid in the API plan — the service only pays off if NIM throttling/latency is unacceptable or volume grows.
