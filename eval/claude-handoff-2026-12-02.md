# NomosX v2 / Radar handoff for Claude — 2026-12-02

Working tree: `C:\Users\DELL\Desktop\NomosX-master\.deploy-main`, branch `v2/0-bench`.
This handoff is written to let another model continue without rereading the whole conversation.

## 1. What happened in this session

The original task was to continue the NomosX v2 forecasting benchmark: compare v8/v9 against v5, bisect the v8 levers, decide whether to scale to the 200-question bank, and then continue the broader validation plan.

Main sequence:

1. v8 was worse than the originally reported v5 score, but the comparison had been miscalibrated:
   - reported v5 `0.1874` used the old v4 Platt transform;
   - v8 `0.1957` was raw/identity;
   - raw-ish v5 after inversion is about `0.1929`.
   Therefore the v8-vs-v5 difference is tiny and statistically inconclusive at n=30.
2. The v2 provider ensemble was rebased to providers that actually work:
   - fixed members: Sonnet + DeepSeek;
   - Kimi slot: Google Gemini flash-lite substitute;
   - GLM slot: freepool/auto;
   - fifth member: repeat DeepSeek.
3. Three 30-question bisection cells were completed, 30/30 each:
   - `b0s0`: belief OFF, similar_questions OFF;
   - `b0s1`: belief OFF, similar_questions ON;
   - `b1s1`: belief ON, similar_questions ON.
4. A 200-question run was launched with the winning bisection config.
5. During that run, a severe benchmark construction bug was found: most questions still contained uninterpolated `{resolution_date}` and `{forecast_due_date}` placeholders. This invalidates the absolute scores of all prior v2 backtests.
6. The runner and bank were fixed, the contaminated calibration artifacts reset, and the user asked to stop spending tokens on benchmarking and instead launch a real Radar run.
7. A real `breaking` Radar/ThinkTank funnel run completed. It produced one strong artifact but the publication gate correctly held it.

## 2. Commits created in this session

Relevant commits, newest last:

- `eb6cf2e fix(eval): retry timed-out backtest questions on resume`
  - `--resume` no longer treats `p:null` rows as completed; transient timeouts can be retried.
- `0ecbab2 test(eval): select the v9 similar-only configuration`
  - records the initial v9 config choice and the n=30 Platt/member fits.
- `153bd63 test(eval): record the v9 bisection runs`
  - commits the three 30-question v9 run JSONs.
- `821b57d test(eval): add holdout analysis for the v9 bank run`
  - adds `eval/analyze-v9-200.mjs`;
  - adds `--holdout` support to `platt-fit.mjs` and `member-fit.mjs`.
- `6af27f8 fix(eval): instantiate backtest question dates`
  - critical fix: replaces `{resolution_date}` and `{forecast_due_date}` in question/background/resolution criteria before engines see them.
- `5d5a5d7 fix(eval): reset benchmark state after date-instantiation fix`
  - makes all 200 bank ids unique by suffixing duplicate ids with resolution date;
  - resets Platt to identity;
  - resets member weights to uniform because prior fits were contaminated.

Do not revert these fixes without understanding the benchmark-invalidation section below.

## 3. v9 bisection result — valid only as a same-defect comparison

Final 30-question bisection results:

| cell | config | raw brier | cost |
|---|---|---:|---:|
| `b0s0` | belief OFF, similar OFF | 0.2063 | $1.07 |
| `b0s1` | belief OFF, similar ON | **0.1964** | $1.06 |
| `b1s1` | belief ON, similar ON | 0.2040 | $1.07 |

Paired bootstrap deltas:

| comparison | mean delta | bootstrap 95% CI | interpretation |
|---|---:|---:|---|
| `b0s1 - b0s0` similar effect | **-0.0099** | [-0.0314, +0.0141] | directional benefit, not decisive |
| `b1s1 - b0s1` belief effect | **+0.0076** | [-0.0118, +0.0246] | belief mildly harmful |
| `b1s1 - b0s0` | -0.0023 | [-0.0127, +0.0076] | noise |

Decision made at the time: **belief OFF + similar_questions ON**.

Important caveats:

- These runs were all performed before the date-instantiation fix.
- Because every cell suffered the same defect, the relative lever comparison may still be informative, but the absolute briers are not valid.
- Belief behaves like an anchor: in `b1s1`, member probabilities were within mean absolute deviation ~0.044 of the belief posterior.
- Base rates are heavily pegged at exactly 0.5 across members.
- `similar_questions` is crude lexical matching over the bank. It returns individual analogues, not a cleaned aggregate base-rate frequency. Offline analysis found that analogue positive rate did not separate YES/NO outcomes well.

## 4. 200-question benchmark — completed but invalid as an absolute measurement

Run artifact: `eval/backtest/runs/v2-200-v9-b0s1.json`  
Analysis: `eval/backtest/runs/v2-200-v9-b0s1.analysis.txt`

Official runner result:

- 200/200 completed;
- 0 errors;
- cost `$6.55`;
- duration about 11250s;
- reported brier `0.2012`.

Unique-id analysis before the id fix saw only 189 unique ids:

- all unique rows: calibrated `0.1989`, raw `0.1998`;
- fit30: calibrated `0.1864`, raw `0.1923`;
- holdout unique rows: calibrated `0.2012`, raw `0.2012`;
- constant 1/3 baseline on holdout: `0.2285`.

Cohort pattern on holdout:

| cohort | calibrated/raw brier | note |
|---|---:|---|
| ACLED/conflict | ~0.069/0.064 | strong |
| Wikipedia/macro | ~0.060/0.040 | strong |
| dbnomics/macro | ~0.210/0.257 | weak |
| FRED/macro | ~0.257/0.240 | weak |
| yfinance | ~0.264/0.258 | weak |
| Polymarket | ~0.401/0.402 | very weak |
| Manifold | ~0.330/0.347 | very weak |

Critical interpretation:

- These absolute numbers are **not valid** because 169/200 question rows still had `{resolution_date}` and `{forecast_due_date}` placeholders when the run was performed.
- The model usually did not know the actual target date it was forecasting for. It only knew the simulated as-of date.
- The bank had only 189 unique ids for 200 rows because some ids represented multiple horizons/resolution dates.
- Therefore do not use this run as evidence that v9 is better/worse than v5/v8 in absolute terms.

Useful diagnostics despite the invalid benchmark:

- Platt did not help out-of-sample; raw and calibrated were effectively tied at the end.
- Earlier 5-fold checks on partial data suggested both global and hierarchical Platt hurt out-of-fold versus raw.
- Best individual members were often DeepSeek/Google, but differences vs ensemble were within noise.
- The ensemble is not obviously better than its best members; aggregation/supervisor value remains unproven.
- DeepSeek `deepseek-v4-pro` in jsonMode is deliberately substituted to `deepseek-flash` by `unified-llm.ts` because reasoning models ignore JSON response format. The benchmark did not actually use pro for those JSON member calls.

## 5. Benchmark fixes now applied

`eval/backtest-run.mjs` now instantiates dates in:

- `question`;
- `background`;
- `resolutionCriteria`.

`eval/backtest/questions.json` now has 200 unique ids for 200 rows. Duplicate ids were suffixed with `@<resolutionDate>`.

`eval/backtest/platt.json` is identity again:

```json
{"a":1,"b":0,"note":"identity — prior fit invalidated by uninstantiated benchmark dates"}
```

`eval/backtest/member-weights.json` is uniform again.

Do not refit Platt/member weights until a clean fixed-date benchmark exists. If fitting later, use cross-validation or a holdout; in-sample n=30 Platt is known to overfit badly.

## 6. Real Radar run — completed

Command used:

```bash
LLM_PRE_SUSPENDED=openai,kimi,glm node --env-file=../.env.local --import tsx scripts/test-funnel.ts breaking
```

Artifacts:

- full log: `scripts/radar-live-run.log` (not committed, large);
- auto summary: `scripts/radar-live-run.summary.txt`;
- generated HTML: `scripts/output-funnel.html`.

Result:

- mode: `breaking`;
- duration: **87.1 min**;
- cost: **$0.7185**;
- topics collected: **2**;
- published: **0**;
- held: **1**;
- failed: **0**.

Held publication:

- publication id: `cmx5kr61o032qllwaqzarmtqh`;
- brief id: `cmx5kpfa902zmllwazfruegkf`;
- topic: international organizations withdrawing from implementation of state deportation/expulsion practices;
- status: `held`;
- trust: **86**;
- quality: **63**;
- words: **7339**;

- sources: **37**;
- citations: **106**;
- unique citations: **21**;
- citation coverage: **88.9%**;
- claim count: **54**;
- cited claim count: **48**;
- uncited claim ratio: **11.1%**;
- readiness: **true**;
- HTML size: about 125770 chars.

Why held:

- binary judge: **6/8**;
- failed criteria: `required_elements`, `decision_ready`;
- `length_excess` revision failed and reportedly lost numeric claims (`600, 700, 400, 000000, 111111` — the zeros look suspicious);
- substance weakness was resolved by revision;
- regen was adopted after independent judge preferred it, improving internal attempt score 205 → 214, but gate remained hold.

Positive signs:

- Devil's Advocate final verdict: `PUBLISH`, strength 66/100, fatal 0, major 3.
- Form grid shadow: 8/8, score 100.
- Readiness was true.
- Trust was high at 86.
- The fail-closed gate worked: no unsafe/incomplete publication.

Tension to investigate: form grid says 8/8 but binary judge says 6/8. Either the rubrics measure different things, or one judge is inconsistent.

## 7. Provider/runtime problems seen in the Radar run

Non-fatal but important:

- Tavily circuit breaker tripped repeatedly.
- Cohere embeddings are payment-dead (`HTTP 402`); SemanticEngine degraded to zero vectors many times.
- Anthropic `fact_check` failed once with `"thinking.type.between_tools" is not supported for this model`; fallback to freepool/cerebras succeeded.
- One DeepSeek `enrichment_reasoner` call returned unparseable JSON.
- Gemini works in benchmark context but can be quota/retry-prone.
- OpenAI/Kimi/GLM are treated as dead-credit providers and were pre-suspended for the Radar run.

## 8. Current state judgment

Benchmarking:

- All previous absolute v2 benchmark scores should be treated as contaminated by the date-placeholder bug.
- The relative similar-vs-belief bisection is still weak evidence, not proof.
- A clean fixed-date benchmark is required before making claims about v5/v8/v9 absolute performance.

Production/Radar:

- The main pipeline is operational end-to-end.
- The gate is doing its job.
- The biggest quality blocker is no longer basic reliability; it is editorial completeness and decision-readiness.
- The held artifact is strong enough to inspect manually: high trust, high citation coverage, many sources, but judge says required elements and decision readiness are missing.

## 9. Recommended next steps in order

1. **Inspect `scripts/output-funnel.html` manually or with Claude**
   - Determine what `required_elements` and `decision_ready` mean concretely for this article.
   - Check whether the artifact truly lacks a decision-ready bottom line or whether the judge is too strict/inconsistent.
2. **Reconcile form grid vs binary judge**
   - Form grid: 8/8, score 100.
   - Binary judge: 6/8, failed `required_elements`, `decision_ready`.
   - Log criterion-level rationales if not already persisted; otherwise inspect the pipelineRun `steps` JSON.
3. **Fix the length_excess repair bug**
   - The revision claims it lost numeric claims including suspicious zero strings.
   - A repair that removes numeric evidence is harmful; inspect revision-controller logic and add regression tests.
4. **Fix Anthropic fact_check tool-calling configuration**
   - Remove unsupported `thinking.type.between_tools` for `claude-sonnet-5-5` or route that task differently.
5. **Resolve embedding degradation**
   - Either fund/fix Cohere, use another configured embedding backend, or make semantic degradation explicit in scoring.
   - Zero-vector fallback silently degrades semantic search.
6. **Investigate Tavily circuit**
   - Determine whether key/quota is exhausted or whether the breaker stuck open.
7. Only then consider another Radar run.
   - Repeating now without inspecting the held artifact risks spending another ~$0.7-1 for the same hold.
8. If benchmarking resumes:
   - first run a clean fixed-date 30-question smoke test;
   - do not compare it directly to old malformed-run absolute scores;
   - use the same fixed runner and unique-id bank;
   - only after that consider a fixed 200-question run.

## 10. Useful commands

Check Radar result summary:

```bash
cat scripts/radar-live-run.summary.txt
```

Inspect the final funnel outcome:

```bash
sed -n '/── OUTCOME/,$p' scripts/radar-live-run.log
```

Run the same Radar validation again:

```bash
LLM_PRE_SUSPENDED=openai,kimi,glm node --env-file=../.env.local --import tsx scripts/test-funnel.ts breaking
```

Run a future corrected 30-question v2 benchmark smoke test:

```bash
NOMOSX_V2_BELIEF=0 NOMOSX_V2_SIMILAR_QUESTIONS=1 NOMOSX_V2_RESEARCH_LEAD=deepseek/deepseek-flash LLM_PRE_SUSPENDED=openai,kimi,glm node --env-file=../.env.local --import tsx eval/backtest-run.mjs   --engine v2 --bank eval/backtest/questions-30.json --concurrency 3   --question-timeout-ms 1800000   --out eval/backtest/runs/v2-30-v10-fixeddates-b0s1.json --resume
```

Analyze the old 200 run artifact:

```bash
node eval/analyze-v9-200.mjs eval/backtest/runs/v2-200-v9-b0s1.json
```

## 11. Things not to do

- Do not treat the completed 200-question run as a valid absolute benchmark.
- Do not refit Platt/member weights from malformed-date artifacts.
- Do not infer production Radar quality from the v2 forecasting benchmark; the main Radar pipeline does not use `lib/v2/forecast` yet.
- Do not assume similar_questions is proven; evidence is directional only.
- Do not spend on another full Radar run before understanding why this one failed `required_elements` and `decision_ready`.
