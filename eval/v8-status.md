# v8 run — state for continuation (2026-12-01)

## Completed measurement
`eval/backtest/runs/v2-30-v8.json` is complete: **brier 0.1957**, scored 30/30,
cost $1.746, 2432s. This is worse than **v5=0.1874** and v1=0.1926.

Important correction found while bisecting: the belief state was computed in
`research()` but was never injected into the forecaster prompt. The completed
v8 run therefore measured **belief-off / similar_questions-on** in practice
(plus clamps 2–98 and the sonnet/kimi/deepseek/glm×2 ensemble). It still paid
the belief-state research call, but that prior could not affect forecasts.

Member-level briers (raw member probabilities):

| member | v5 | v8 |
|---|---:|---:|
| sonnet | 0.1984 | 0.2048 |
| kimi | 0.1768 | 0.2004 |
| deepseek | 0.1826 | 0.2034 |
| glm | 0.1843 | 0.1935 |
| glm-2 | 0.1843 | 0.1935 |

Regression pattern: v8 has 17/30 predictions in `[0.4,0.6)` vs 10/30 in v5.
The largest degradations are mostly NO questions drifting upward toward the
centre (ECB_EXR +0.145 brier, FCX +0.142, SWKS +0.118, APA +0.104). This is
consistent with noisy analogues/base rates pulling members toward 0.5, but at
n=30 provider stochasticity is also large.

## v9 — substituted-provider re-baseline
Env toggles added and typechecked:

- `NOMOSX_V2_BELIEF=0` — skip the lead belief-state call/prompt block
- `NOMOSX_V2_SIMILAR_QUESTIONS=0` — remove the similar_questions tool from sub-agents

Provider credit checks after the first aborted bisection:

- Moonshot/Kimi: `429 insufficient balance` (directly verified)
- z.ai/GLM: `429 insufficient balance or no resource package` on 5.2, 5.3 and 4.5-air
- OpenAI: `429 no credits remaining`; OpenRouter: `total_credits=0`
- Google: key valid; `gemini-3.8-flash`/`3.7/3.6/3.5` mostly 503 high-demand,
  but `gemini-3-flash-preview` and `gemini-3.1-flash-lite` return valid JSON

User chose substitution, so v9 re-baselines the ensemble instead of measuring
fallback-contaminated v8 cells:

| role | v9 default |
|---|---|
| research planner + belief compressor | `google/gemini-3.1-flash-lite` |
| former Kimi ensemble slot | `google/gemini-3-flash-preview` |
| former GLM ensemble slot | `freepool/auto` (currently groq/openai/gpt-oss-120b) |
| fifth member | `deepseek-2` (`deepseek-v4-pro`, jsonMode serves flash) |
| fixed members | sonnet + deepseek |

The substitution is configurable with `NOMOSX_V2_RESEARCH_LEAD`,
`NOMOSX_V2_KIMI_SUBSTITUTE`, `NOMOSX_V2_GLM_SUBSTITUTE` and
`NOMOSX_V2_FIFTH_MEMBER` (`provider/model`). Benchmark commands must set
`LLM_PRE_SUSPENDED=openai` — the env file pre-suspends google, while OpenAI
remains correctly suspended. Gemini pricing entries were added for accurate
run cost. Repeat members now disable cache/coalescing, so `-2` is a real
independent draw. Unknown members receive the mean fitted weight instead of
a 4× overweight.

Because the ensemble changed, the old v8 file is no longer a valid control.
The v9 bisection uses three fresh cells:

| run | belief | similar_questions | output | log |
|---|---:|---:|---|---|
| v9 control | off | on | `v2-30-v9-b0s1.json` | `v2-v9-b0s1.log` |
| v9 no-similar | off | off | `v2-30-v9-b0s0.json` | `v2-v9-b0s0.log` |
| v9 belief-on | on | on | `v2-30-v9-b1s1.json` | `v2-v9-b1s1.log` |

Interpretation: compare `b0s0` vs `b0s1` for the marginal effect of
similar_questions; compare `b1s1` vs `b0s1` for the marginal effect of an
actually injected belief prior. Keep the noise caveat: n=30, temperature >0,
no paired seeding. The missing B1S0 cell means interactions are unmeasured.

The runner now supports `--resume` from the checkpoint in `--out`, so an
interrupted paid run can be continued without redoing completed questions.
It also exits explicitly after writing the final report so provider sockets
cannot hang a sequential driver.

## Next steps in order
1. If the best bisected config beats v5=0.1874, refit Platt on that run:
   `node eval/platt-fit.mjs eval/backtest/runs/<best>.json` then commit platt.json
2. member-fit: `node eval/member-fit.mjs eval/backtest/runs/<best>.json`
3. 200-question bank run with the selected env config:
   `--bank eval/backtest/questions.json --concurrency 3` (~$10-12, ~3-4h) — enables hierarchical Platt + real member weights
4. Enlarge similar_questions corpus only if the lever is not harmful: 52k OpenForesight questions or full Metaculus export (bank-only today)
5. v2.1 quantitative track: Chronos-2/TimesFM for fred/dbnomics questions (worst cohort 0.35-0.40)
6. §0.2 frozen set: re-record 10 subjects via scripts/replay-run.ts --record, measure ≥8/10 publishable
7. Dispatcher switchover (§6): route 1 subject/cycle to v2, criterion 5 clean cycles ≤$2.5
8. PR: https://github.com/RodrigueGeorges/NomosX-master/pull/new/v2/0-bench (gh unauthenticated)

## Known issues
- dbnomics API unreachable from this machine (35s timeouts) — degrades gracefully
- dbnomics meteofrance temperature questions all ~0.4-0.5 wrong-direction in v5/v8
- Latency regression was concurrency=1 accident, NOT belief state — v8 ran with --concurrency 3
- v5/v8 glm and glm-2 were coalesced when concurrent (`[LLM] coalesced in-flight duplicate`); v9 repeat members disable cache/coalescing
