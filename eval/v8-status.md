# v8 run — state for continuation (2026-12-01)

## Completed measurement
`eval/backtest/runs/v2-30-v8.json` is complete: **brier 0.1957**, scored 30/30,
cost $1.746, 2432s. This is worse than **v5=0.1874** and v1=0.1926.
Calibration caveat: v5 ran with the v4 Platt fit (`a=1.1744,b=-0.4323`),
while v8 intentionally ran with identity Platt. Inverting that monotone v4
transform recovers an approximate raw v5 brier of **0.1929**; the like-for-like
raw v8−v5 gap is therefore only **+0.0028**, not +0.0083. Re-fitting v8
in-sample gives `a=0.7743,b=-0.3251` and brier **0.1890**, but a leave-one-out
Platt evaluation on v8 is **0.2138** — at n=30 the in-sample fit is not
trustworthy as evidence of improvement.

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
n=30 provider stochasticity is also large. A paired bootstrap of the raw-ish
v8−v5 per-question brier deltas gives mean +0.0028 with 95% CI approximately
[-0.031,+0.036] (14 worse, 16 better) — the completed v8 regression is not
statistically distinguishable from noise, and much of the apparent gap was a
calibration artifact.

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
| research planner + belief compressor | `google/gemini-3.1-flash-lite` default; bisection pins `deepseek/deepseek-flash` to halve Google rate pressure |
| former Kimi ensemble slot | `google/gemini-3.5-flash-lite` |
| former GLM ensemble slot | `freepool/auto` (currently groq/openai/gpt-oss-120b) |
| fifth member | `deepseek-2` (`deepseek-v4-pro`, jsonMode serves flash) |
| fixed members | sonnet + deepseek |

The substitution is configurable with `NOMOSX_V2_RESEARCH_LEAD`,
`NOMOSX_V2_KIMI_SUBSTITUTE`, `NOMOSX_V2_GLM_SUBSTITUTE` and
`NOMOSX_V2_FIFTH_MEMBER` (`provider/model`). Benchmark commands must set
`LLM_PRE_SUSPENDED=openai,kimi,glm` explicitly — the env file pre-suspends
google, while OpenAI/Kimi/GLM are the confirmed dead-credit providers. Gemini
pricing entries were added for accurate run cost. Repeat members now disable
cache/coalescing, so `-2` is a real independent draw. Unknown members receive
the mean fitted weight instead of a 4× overweight.

Gemini reliability fix after the first aborted v9 control: Gemini 3 thinking
is enabled by default and `max_tokens` covers hidden thinking plus the visible
answer, so a 1200-token JSON forecast could return ~30 visible tokens of
truncated/invalid JSON or time out. `callOpenAICompatible` now sends
`reasoning_effort:'low'` for non-reasoning/JSON Google calls (and floors the
cap at 1200), while true reasoning tasks use high effort with a 4000 floor.
Direct long-prompt probes then returned complete valid JSON; `tsc --noEmit`
passes. The pre-fix partial control is not a valid measurement artifact.
Google's provider timeout is now 120s because real forecast calls take 23-34s
before retries; 60s was converting slow-but-valid Gemini calls into duplicate
freepool fallback members. The bisection also pins
`NOMOSX_V2_RESEARCH_LEAD=deepseek/deepseek-flash`: using Gemini for both the
planner and the ensemble slot doubled pressure on the same rate-limited key,
and the first instrumented control still fell back to freepool in the Google
member slot. A direct probe then showed `gemini-3-flash-preview` itself is
quota-exhausted (`429 exceeded your current quota` even for a tiny call), while
`gemini-3.5-flash-lite` returns complete valid JSON in ~1s on the long
forecast-prompt probe; the Kimi-substitute default is therefore
`google/gemini-3.5-flash-lite`.

The adapter now records `rawMean`, member `baseRates`, `toolCounts` and
`sourceMix` in each result's reasoning JSON. `toolCounts.similar_questions`
is the exposure check for the similar-questions lever — without it a null
b0s0/b0s1 difference would be uninterpretable — and `served` remains the
fallback-contamination check for each member.

Because the ensemble changed, the old v8 file is no longer a valid control.
The v9 bisection uses three fresh cells:

| run | belief | similar_questions | output | log |
|---|---:|---:|---|---|
| v9 control | off | on | `v2-30-v9-b0s1.json` | `v2-v9-b0s1.log` |
| v9 no-similar | off | off | `v2-30-v9-b0s0.json` | `v2-v9-b0s0.log` |
| v9 belief-on | on | on | `v2-30-v9-b1s1.json` | `v2-v9-b1s1.log` |

All three cells pin `NOMOSX_V2_RESEARCH_LEAD=deepseek/deepseek-flash` and
`LLM_PRE_SUSPENDED=openai,kimi,glm`; the Kimi substitute is the committed
`google/gemini-3.5-flash-lite` default.

Interpretation: compare `b0s0` vs `b0s1` for the marginal effect of
similar_questions; compare `b1s1` vs `b0s1` for the marginal effect of an
actually injected belief prior. Keep the noise caveat: n=30, temperature >0,
no paired seeding. The missing B1S0 cell means interactions are unmeasured.

Offline exposure diagnostic on the 30-question subset: exact-question lexical
matches find ≥3 bank analogues for 24/30 questions, but the analogue positive
rate does not separate outcomes (mean 0.419 for questions resolving NO vs
0.411 for YES). The current corpus/matcher may therefore act mostly as a
centring prior rather than genuine class evidence; treat a raw-brier benefit
with care because it can duplicate what Platt calibration would have learned.

The runner now supports `--resume` from the checkpoint in `--out`, so an
interrupted paid run can be continued without redoing completed questions.
It also exits explicitly after writing the final report so provider sockets
cannot hang a sequential driver.

## v9 bisection result — complete

All three cells scored 30/30 with no final failures (one transient
15-minute timeout in b0s1 was retried successfully at a 30-minute cap).
Costs were about $1.06 per cell, far below the original estimate.

| cell | config | raw brier | cost | mean p |
|---|---|---:|---:|---:|
| b0s0 | belief off, similar off | 0.2063 | $1.07 | 0.396 |
| b0s1 | belief off, similar on | **0.1964** | $1.06 | 0.401 |
| b1s1 | belief on, similar on | 0.2040 | $1.07 | 0.398 |

Paired per-question bootstrap deltas:

| comparison | mean Δ brier | bootstrap 95% CI | direction |
|---|---:|---:|---|
| b0s1 − b0s0 (similar effect) | **−0.0099** | [−0.0314, +0.0141] | 19 better / 9 worse, median −0.0058 |
| b1s1 − b0s1 (belief effect) | **+0.0076** | [−0.0118, +0.0246] | 10 better / 19 worse, median +0.0037 |
| b1s1 − b0s0 | −0.0023 | [−0.0127, +0.0076] | noise |

Decision: use **belief OFF + similar_questions ON** for the next measurement.
The evidence is directional, not statistically decisive. similar_questions is
helpful in most paired questions but one large ECB rate-loss still dominates
part of the effect; excluding that single outlier the mean benefit would be
about −0.022. Belief is mildly harmful and behaves as an anchor: member
probabilities sit within mean absolute deviation 0.044 of the belief posterior.
Base rates remain heavily pegged at exactly 0.5 across all providers, so the
outside-view brick is not producing strong numerical priors.

Refits on b0s1: global Platt `a=0.8385,b=-0.3798`, in-sample raw 0.1963 →
0.1875, but leave-one-out evaluation worsens to about 0.203 at n≈30 — treat
this as a train-time calibration hypothesis, not evidence. Member weights are
near uniform (`sonnet .2466`, `google .2504`, `deepseek .2460`, `freepool
.2570`); freepool was the best single member (0.1899) but not by a meaningful
margin. The 200-question bank contains the 30 fit questions, so validation
must report both all-200 and the 170-question holdout excluding those ids.

## Next steps in order
1. 200-question bank run is launched with belief off + similar on:
   `eval/backtest/runs/v2-200-v9-b0s1.json`, log `v2-200-v9-b0s1.log`.
   It uses the n=30 Platt/member fits above; score the 170 non-overlapping
   questions separately because the 30 fit ids are inside the bank.
2. When it finishes, refit Platt/member weights on the 170 holdout only if
   the fit questions cannot be separated cleanly; otherwise compare raw and
   calibrated performance before adopting them.
3. Enlarge/upgrade similar_questions only if the lever remains non-harmful:
   52k OpenForesight questions or full Metaculus export, plus aggregate
   frequency output rather than a bare list of analogues.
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
