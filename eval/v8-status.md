# v8 run — state for continuation (2026-12-01)

## Running now
`v2-30-v8.json` writing incrementally (checkpoint system). Measures belief-state + similar_questions + clamps 2-98, ensemble sonnet/kimi/deepseek/glm×2 (gemini removed — no credits).
Compare final brier vs **v5=0.1874**, v1=0.1926. Early partial (n=7, noisy): 0.2206.

## If v8 worse: bisect levers
NOMOSX_V2 env toggles don't exist yet — add env flags to disable belief state / similar_questions independently, rerun 30q twice (~$1.5 each). Inspect `reasoning` members JSON: check sonnet/glm/deepseek/kimi individual briers, whether belief prior is anchoring members toward 0.5 (regression to mean) or similar_questions noise (ACLED false-positive analogues) is polluting.

## Next steps in order
1. Refit platt: `node eval/platt-fit.mjs eval/backtest/runs/v2-30-v8.json` then commit platt.json
2. member-fit: `node eval/member-fit.mjs eval/backtest/runs/v2-30-v8.json`
3. 200-question bank run: `--bank eval/backtest/questions.json --concurrency 3` (~$10-12, ~3-4h) — enables hierarchical Platt + real member weights
4. Enlarge similar_questions corpus: 52k OpenForesight questions or full Metaculus export (bank-only today)
5. v2.1 quantitative track: Chronos-2/TimesFM for fred/dbnomics questions (worst cohort 0.35-0.40)
6. §0.2 frozen set: re-record 10 subjects via scripts/replay-run.ts --record, measure ≥8/10 publishable
7. Dispatcher switchover (§6): route 1 subject/cycle to v2, criterion 5 clean cycles ≤$2.5
8. PR: https://github.com/RodrigueGeorges/NomosX-master/pull/new/v2/0-bench (gh unauthenticated)

## Known issues
- dbnomics API unreachable from this machine (35s timeouts) — degrades gracefully
- dbnomics meteofrance temperature questions all ~0.4 wrong-direction in v5
- Latency regression was concurrency=1 accident, NOT belief state — v8 running with --concurrency 3
