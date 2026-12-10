# rerank-v1 calibration set (P0 source-integrity, étape 1)

150 (question, source) pairs sampled from the 2026-12-09 reference run corpus
(question: "financial conflict of interest disclosure public officials",
289-source corpus, fixed-seed sample of the 265 abstract-bearing sources).

- Blind-labeled independently by Claude Sonnet 5 and Kimi k3.1-pro
  (YES/NO topical relevance, no degradation hints). Kimi required
  max_tokens=200 — it is a reasoning model, small caps yield empty content.
- `rerank-v1.jsonl` — 138 pairs where both judges AGREE (14 positive,
  124 negative), each with its real bge-reranker-v2-m3 sigmoid score.
- `rerank-v1.disagreements.jsonl` — 12 disagreements with both verdicts.
- Cost: ~$0.18 (Claude) + negligible (Kimi) — within the $1 budget.

Evaluation (2026-12-10): conformal threshold τ=0.0035 (alpha 0.10, full
14-positive calibration set; held-out evaluation on an 80/20 deterministic
split — a topic-DISJOINT split is impossible with a single-question corpus,
the étape-5 multi-question set must provide it). Held-out n=28:
precision 0.625, recall 1.000 (tp=5 fp=3 tn=20 fn=0). The recall side is
the conformal guarantee; precision is enforced downstream (gray-zone LLM +
topical guard) — by design. At τ=0.0035 the filter still auto-drops
101/124 (81%) of negatives at zero LLM cost: negative scores median 0.000,
max 0.376; positives up to 0.971.
