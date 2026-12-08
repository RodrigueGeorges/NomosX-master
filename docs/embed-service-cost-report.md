# Embed service — cost report v2, consumption-based (2026-12-08, corrected)

Railway bills CONSUMPTION, not reserved capacity: vCPU-seconds actually burned
plus GB-hours of RAM actually occupied. An idle embedding service costs almost
only its resident RAM. Rates (order of magnitude, validate on first invoice):
~$20/vCPU-month continuous equivalent, ~$10/GB-month RAM.

## Postgres HNSW vs memory — measured just now (decisive numbers)

| Metric | Value |
|---|---|
| pg_relation_size HNSW | **9.56 GB** (grew from 5GB — 1,254,045 vectors embedded) |
| pg_relation_size GIN | 816 MB |
| shared_buffers | **128 MB** — 1.3% of the index |
| effective_cache_size | 4 GB (planner estimate incl. OS cache) |
| db total | 24.6 GB |

HNSW does RANDOM access across the whole graph — with 128MB of buffers over a
9.56GB index, a cold memory means storage IO on nearly every hop. The
cold-restart bench is therefore genuinely decisive, per the agreed rule:
p95 < 500ms cold -> touch nothing; else halfvec first (halves index AND fits
more graph per buffer byte), more RAM second. Neon compute auto-suspend gives
the cold-memory condition naturally after idle — no manual restart needed.

## The three service configurations, consumption-based

Assumes query-time usage only: sparse requests, CPU idle >95% of the time.
CPU cost is then negligible; RAM occupation dominates.

| Config | Resident RAM | CPU avg | Monthly cost | Note |
|---|---|---|---|---|
| fp32 text-only rekeyed, always-on | ~5.5 GB | <0.2 vCPU | ~$55 RAM + ~$4 CPU = **~$59** | dominated by RAM, not capacity |
| int8 ONNX, always-on | ~2.5 GB | <0.2 vCPU | ~$25 + ~$4 = **~$29** | dominant config: cheaper AND 3-4× faster |
| int8 with sleep (scale-to-zero) | 0 when idle | ~0 | **~$0-5** cold-start cost per wake | NOT native on Railway — no auto scale-to-zero; options: (a) manual/serverless GPU wake-at-run-start (already wired in pipeline-init), (b) Railway cron pausing, (c) accept always-on int8 at $29 |

Correction of my earlier error: I had priced RESERVED capacity (4 vCPU/8GB
continuous = $160). Real consumption pricing makes even fp32 always-on
cheaper than the wrong estimate — and int8 always-on lands at ~$29/month.

## Serverless GPU for the weekly document batch (unchanged)
L4 ~$0.75-0.80/h per-second: 10-20k docs in 20-30 min = under $0.50/week.
