# Max-power retrieval program (2026-12-08) — target: maximum quality, cost secondary

Invariants: every step is measured on the SAME bench before/after — recall@10,
relevance on 20 questions, latency p95 — with its cost attached. No step
survives without a measured gain.

## The bench (built first — everything depends on it)
`scripts/index/bench-quality.ts`: 20 fixed questions (the compare3 set, FR/EN
balanced), golden relevance set established once per corpus state (top-10 of
the exact brute-force scan as reference), then per configuration:
- recall@10 of the retrieval stack vs the reference
- relevance: cross-check top-10 against the golden set (precision overlap)
- latency p50/p95 end-to-end
Costs attached per config. Output: bench-quality-results.json + markdown row.

## Step 1 — query embedding on serverless GPU in bf16, woken at run start
- nemotron-3.5-embed bf16 on Modal/Runpod L4, scale-to-zero, wake wired in
  pipeline-init (ALREADY in place). bf16 on GPU is native-speed — queries
  ~50-100ms instead of seconds CPU. Full 2048-dim output (no truncation) once
  step 3 lands; 1536-truncated compatible meanwhile — SAME weights, parity
  with NIM guaranteed by construction.
- Chain: GPU bf16 → int8-on-Railway first fallback → capped NIM → keyword-only.
- Cost: L4 $0.75-0.80/h per-second; per run a few minutes warm — cents/run.
- Measure: latency p95 query embedding + end-to-end vs current.

## Step 2 — cross-encoder reranker on top-100/200 candidates
- LICENSE VERIFIED: nvidia/llama-nemotron-rerank-1b-v2 — OpenMDW-1.1,
  commercial use allowed, 26 languages incl. French, 8192-token passages.
- Deployment: same serverless GPU service (shares the wake, marginal cost
  ~zero additional since the GPU is already warm for embeddings).
- Integration: hybrid retrieval returns 100-200 candidates (RRF merged),
  reranker reorders before downstream consumption. Candidates batch-scored
  in one or two GPU calls.
- Measure: recall@10 and relevance jump vs pre-rerank ordering — the single
  biggest expected quality gain of the program.

## Step 3 — full re-encode in halfvec 2048 dims on rented GPU
- CURRENT vectors are truncated to 1536 of 2048 — 25% of the semantic signal
  was cut for storage. Full 2048 halfvec: same memory as fp32-1536, full signal.
- Migration: new column or re-tag, re-encode 1.4M docs on rented GPU
  (bf16, ~10-20 docs/s → 20-40h GPU time, ~$30 on L4, parallelizable),
  HNSW index REBUILT on the new column, atomic cutover per-source-class.
- Measure: recall@10 delta from the recovered 384 dimensions.

## Step 4 — passage-level index (SourceChunk)
- abstracts AND full texts chunked (~512 tokens, 15% overlap), each chunk
  embedded, parent-document join for citations. Lazy chunking for full text
  (already documented); abstracts immediate.
- Schema: SourceChunk(id, sourceId, seq, text, embedding halfvec, embeddingModel).
- Measure: recall@10 on questions whose evidence lives mid-document — the
  case document-level embedding structurally misses.

## Step 5 — Neon compute sized for index cache
- HNSW random-access needs the graph in cache; measured: 9.56GB index vs
  128MB shared_buffers. Target: shared_buffers >= 60-70% of index size.
- Neon compute tiers: each CU = 4GB RAM. Index at 2048-halfvec will be
  ~same bytes as now + chunks (step 4 multiplies rows — size TBD by measure).
- Cost: Neon ~$0.16/CU-hour continuous → 2CU ≈ $230/mo, 4CU ≈ $460/mo.
  Decision AFTER steps 3-4 measurement — the index size determines the tier.
- ALTERNATIVE to price against Neon (2026-12-08): dedicated Postgres+pgvector
  on Hetzner — CCX33 (8 vCPU / 32GB RAM) ≈ $55/mo, CCX43 (16 vCPU / 64GB)
  ≈ $110/mo. Trade: you own the pgvector upgrades, backups, failover —
  operational burden Neon absorbs. Price it honestly: 32GB holds the HNSW
  index + working set at ~25% of the Neon 4CU cost; the question is ops time,
  not money.

## Execution order and dependencies
Bench first. Step 1+2 deploy together on the same GPU service. Step 3 is the
long batch (can run in parallel). Step 4 after 3 (chunk embeddings go straight
to halfvec-2048). Step 5 last, sized on measured reality.
