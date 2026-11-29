"""
NomosX stack simulator v3 — calibrated on run 11 (weekly cycle, 3 topics, 6 pipelines,
0 published, quality 62-70, DA 32-50, critic 51-61, $7.05, 243 min).

Models the CURRENT bottlenecks (not those of v10):
  topic source (editorial planner labels vs radar signals + forecastQuestion),
  evidence-bound descriptive thesis vs forecast-as-thesis,
  scenario layer (editorial probabilities when the elector is skipped),
  embeddings / SearXNG / Docling health, regeneration policy,
  agentic forecaster count and supervisor, composite quality gate.
Every simulated run draws its own calibration inside a plausible range.

Usage: python3 scripts/sim/stack_sim3.py [--trials 500] [--runs 3000]
"""
import json, os, sys
import numpy as np
import optuna

HERE = os.path.dirname(os.path.abspath(__file__))
arg = lambda k, d: int(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
TRIALS, RUNS = arg("--trials", 500), arg("--runs", 3000)
optuna.logging.set_verbosity(optuna.logging.WARNING)

BOOL = ["holdout_regen", "blind_supervisor", "question_verifier", "judge_ensemble", "radar_questions", "forecast_as_thesis", "elector_always", "embed_fix", "searxng_fix",
        "docling_fix", "quant_core", "spec_everywhere"]
# run-11 configuration (what actually ran)
CURRENT = dict(holdout_regen=0, blind_supervisor=0, question_verifier=0, judge_ensemble=0, radar_questions=0, forecast_as_thesis=0, elector_always=0, embed_fix=0, searxng_fix=0,
               docling_fix=0, quant_core=0, spec_everywhere=0, honest_probs=0, n_forecasters=3,
               supervisor=0, regen="always", quality_th=70)
LABELS = {
    "holdout_regen": "Régénération : sélection par un juge, barrière par un juge indépendant (contre la malédiction du gagnant)",
    "blind_supervisor": "Superviseur aveugle aux probabilités (résumé des arguments, pas la fourchette des votes)",
    "question_verifier": "Vérificateurs de question avant run (ambiguïté, résolvabilité, biais « ça arrive »)",
    "judge_ensemble": "Barrière de qualité = moyenne de 3 juges de familles différentes (au lieu d'un score composite à un juge)",
    "radar_questions": "Sujets issus du radar + forecastQuestion (au lieu du planificateur hebdomadaire)",
    "forecast_as_thesis": "La prévision sur la question devient la thèse ; la liaison ne porte que sur les prémisses factuelles",
    "elector_always": "Élection Monte Carlo toujours exécutée (plus de probabilités éditoriales)",
    "honest_probs": "Probabilités de scénario honnêtes (5be1d62)",
    "embed_fix": "Embeddings réparés (0 vecteur nul)",
    "searxng_fix": "SearXNG auto-hébergé et joignable",
    "docling_fix": "Docling stable (texte intégral)",
    "quant_core": "Cœur quantitatif : séries réelles (DBnomics, FRED, Eurostat)",
    "spec_everywhere": "questionSpec propagée à la régénération et au contrôle de substitution",
    "supervisor": "Superviseur d'arbitrage des prévisionnistes",
}


POSTERIOR = None   # filled by abc_calibrate(): array of accepted parameter vectors
ABC_KEYS = ["src_base", "da_base", "judge_sd", "planner_wellposed", "fake_prob_penalty"]
ABC_PRIOR = dict(src_base=(50, 66), da_base=(20, 44), judge_sd=(2, 10), planner_wellposed=(0.0, 0.4),
                 fake_prob_penalty=(0, 20))
# run 11 observed summaries (6 pipelines): quality mean 64.2, DA mean 44 (5 measured), 0 published
OBSERVED = dict(quality=64.2, da=44.0, publish=0.0)


def draw(rng, n):
    if POSTERIOR is not None:
        idx = rng.integers(0, len(POSTERIOR), n)
        post = {k: POSTERIOR[idx, i] for i, k in enumerate(ABC_KEYS)}
    else:
        post = dict(src_base=np.full(n, 58.0), da_base=np.full(n, 32.0), judge_sd=rng.uniform(4, 8, n),
                    planner_wellposed=rng.uniform(0.05, 0.3, n), fake_prob_penalty=rng.uniform(8, 16, n))
    return dict(**post,
        radar_wellposed=rng.uniform(0.6, 0.9, n),      # forecastQuestion with forecastability skip
        answer_if_desc=rng.uniform(0.15, 0.45, n),     # descriptive thesis answers forecast question
        agentic_w=rng.uniform(0.35, 0.7, n),
        voter_sd=rng.uniform(0.6, 1.2, n),             # run 11: IQR 0.73 on 3 voters
    )


def simulate(s, n=RUNS, seed=0):
    rng = np.random.default_rng(seed)
    P = draw(rng, n)
    b = {k: bool(s.get(k, 0)) for k in BOOL + ["honest_probs", "supervisor"]}
    d = rng.uniform(0, 1, n)
    p_true = rng.beta(2, 2, n)

    p_wp = P["radar_wellposed"] if b["radar_questions"] else P["planner_wellposed"]
    if b["question_verifier"]:
        p_wp = 1 - (1 - p_wp) * 0.4          # verifiers reject ~60 % of ill-posed questions before spend
    wellposed = rng.random(n) < p_wp

    # corpus: run 11 full-text 44 %, 279 zero vectors, SearXNG dead 31x, Docling failed 27x
    fulltext = 0.30 + 0.12 * b["docling_fix"] + 0.06 * b["searxng_fix"]
    q_c = np.clip(0.35 + 0.35 * fulltext + 0.08 * b["embed_fix"] + 0.05 * b["searxng_fix"]
                  + 0.06 * b["quant_core"] + rng.normal(0, 0.05, n), 0, 1)

    q_a = np.clip(0.18 + 0.65 * q_c - 0.12 * d + 0.06 * b["quant_core"] + rng.normal(0, 0.07, n), 0, 1)
    if s["regen"] in ("always", "gated"):
        q_a_regen = np.clip(q_a + rng.normal(0.03, 0.03, n), 0, 1)
    else:
        q_a_regen = q_a

    # does the note answer the (operationalised) question?
    answers = wellposed & (b["forecast_as_thesis"] | (rng.random(n) < P["answer_if_desc"]))
    detected = b["spec_everywhere"] | (rng.random(n) < 0.5)        # run 11: check ran on 1/3 finals
    subst_hold = (~answers) & detected

    # scenario layer: editorial fabricated precision when elector skipped and no honest fix
    fake = (~np.full(n, b["elector_always"])) & (not b["honest_probs"])

    jsd = P["judge_sd"] / (np.sqrt(3) if b["judge_ensemble"] else 1.0)

    def judges(qa):
        da = P["da_base"] + 45 * qa - fake * P["fake_prob_penalty"] + rng.normal(0, 1, n) * jsd
        critic = 25 + 55 * qa + rng.normal(0, 1, n) * jsd
        struct = 52 + 30 * qa + rng.normal(0, 4, n) / (np.sqrt(3) if b["judge_ensemble"] else 1.0)
        src = P["src_base"] + 30 * q_c + rng.normal(0, 3, n)
        quality = 0.5 * src + 0.1 * critic + 0.25 * struct + 0.15 * np.clip(da, 0, 100)
        signoff = (qa + rng.normal(0, 0.06, n)) > 0.58 - 0.04 * (not fake.any())
        return quality, da, critic, signoff

    q1, da1, c1, so1 = judges(q_a)
    if s["regen"] == "always":
        use2 = np.ones(n, bool)
    elif s["regen"] == "gated":
        use2 = (q1 >= s["quality_th"] - 5) & (q1 < s["quality_th"])
    else:
        use2 = np.zeros(n, bool)
    q2, da2, c2, so2 = judges(q_a_regen)
    pick2 = use2 & (q2 > q1)
    qa_final = np.where(pick2, q_a_regen, q_a)
    if b["holdout_regen"]:
        quality, da, _, signoff = judges(qa_final)          # independent judge: no max-of-noise inflation
    else:
        quality = np.where(use2, np.maximum(q1, q2), q1)
        da = np.where(use2, np.maximum(da1, da2), da1)
        signoff = np.where(use2, so1 | so2, so1)

    published = (quality >= s["quality_th"]) & (da >= 40) & signoff & ~subst_hold
    truly_good = (qa_final >= 0.6) & answers & wellposed
    false_pub = published & ~truly_good

    # forecast on the question (only meaningful if well posed and answered)
    K = s["n_forecasters"]
    shared = 0.4
    if b["supervisor"] and not b["blind_supervisor"]:
        shared = 0.6          # showing the vote range: herding raises correlated error (~2x loss of diversity benefit)
    sd = P["voter_sd"] * np.sqrt(shared + (1 - shared) / K) * (0.8 if b["supervisor"] else 1.0)
    logit = np.log(p_true / (1 - p_true))
    p_hat = np.clip(1 / (1 + np.exp(-(P["agentic_w"] * logit + rng.normal(0, 1, n) * sd))), 0.05, 0.95)
    p_pub = np.where(answers, p_hat, 0.5)
    brier = (p_pub - p_true) ** 2 + p_true * (1 - p_true)

    cost = 1.15 + 0.12 * K * 3 / 3 + 0.25 * (K - 3) * (K > 3) + np.where(use2, 1.1, 0) + 0.05 * b["supervisor"] + 0.12 * b["judge_ensemble"] + 0.03 * b["question_verifier"] + 0.05 * b["holdout_regen"] * (s["regen"] != "off")
    minutes = 40 + np.where(use2, 38, 0) + rng.normal(0, 5, n) - 6 * b["searxng_fix"]  # SearXNG 90s deadlines x23

    pubs = max(published.sum(), 1)
    return dict(publish=float(published.mean()), good=float((published & ~false_pub).mean()),
                false_share=float(false_pub.sum() / pubs),
                brier=float(brier[published].mean()) if published.any() else 0.25,
                quality=float(quality.mean()), da=float(da.mean()),
                cost=float(np.mean(cost)), minutes=float(np.mean(minutes)),
                cost_per_good=float(np.mean(cost) / max((published & ~false_pub).mean(), 1e-3)))


def abc_calibrate(n_prior=1500, n_runs=400, keep=0.05, seed=11):
    """Rejection ABC: sample calibration parameters from priors, simulate the run-11 configuration,
    keep the closest 5 % to the observed summaries. Returns the accepted parameter matrix."""
    global POSTERIOR
    rng = np.random.default_rng(seed)
    thetas, dists = [], []
    for i in range(n_prior):
        th = np.array([rng.uniform(*ABC_PRIOR[k]) for k in ABC_KEYS])
        POSTERIOR = th[None, :]
        r = simulate(CURRENT, n=n_runs, seed=seed + i)
        dist = ((r["quality"] - OBSERVED["quality"]) / 2.0) ** 2 + ((r["da"] - OBSERVED["da"]) / 4.0) ** 2 \
            + (r["publish"] / 0.05) ** 2
        thetas.append(th); dists.append(dist)
    thetas, dists = np.array(thetas), np.array(dists)
    acc = thetas[np.argsort(dists)[: max(10, int(keep * n_prior))]]
    POSTERIOR = acc
    return acc


def space(t):
    s = {k: t.suggest_categorical(k, [0, 1]) for k in BOOL + ["honest_probs", "supervisor"]}
    s["n_forecasters"] = t.suggest_int("n_forecasters", 3, 5)
    s["regen"] = t.suggest_categorical("regen", ["always", "gated", "off"])
    s["quality_th"] = t.suggest_int("quality_th", 60, 75, step=5)
    return s


def objective(t):
    s = space(t); r = simulate(s, seed=t.number)
    for k, v in r.items():
        t.set_user_attr(k, v)
    pen = max(0, r["false_share"] - 0.08) * 60 + max(0, r["brier"] - 0.225) * 300
    return -r["good"] + 0.02 * r["cost"] + pen


def main():
    acc = abc_calibrate()
    post_txt = ["## Calibration ABC sur le run 11 (posteriori : moyenne [5e–95e centile])", "| Paramètre | Valeur |", "|---|---|"] + [
        f"| {k} | {acc[:, i].mean():.2f} [{np.percentile(acc[:, i], 5):.2f} – {np.percentile(acc[:, i], 95):.2f}] |"
        for i, k in enumerate(ABC_KEYS)]
    cur = simulate(CURRENT, seed=1)
    study = optuna.create_study(direction="minimize", sampler=optuna.samplers.TPESampler(seed=3))
    study.optimize(objective, n_trials=TRIALS)
    ok = [t for t in study.trials if t.user_attrs.get("false_share", 1) <= 0.08 and t.user_attrs.get("brier", 1) <= 0.225]
    best = max(ok, key=lambda t: (round(t.user_attrs["good"], 2), -t.user_attrs["cost"])) if ok else study.best_trial
    bp = dict(best.params)
    reps = [simulate(bp, seed=100 + i) for i in range(8)]
    agg = {k: np.mean([r[k] for r in reps]) for k in reps[0]}

    # marginal value: switch each lever back to its run-11 value, from best
    marg = []
    for k in BOOL + ["honest_probs", "supervisor"]:
        if bp.get(k) == CURRENT.get(k):
            continue
        cfg = dict(bp); cfg[k] = CURRENT[k]
        r = np.mean([simulate(cfg, seed=200 + i)["good"] for i in range(4)])
        marg.append((k, agg["good"] - r))
    for k in ["regen", "n_forecasters", "quality_th"]:
        if bp[k] != CURRENT[k]:
            cfg = dict(bp); cfg[k] = CURRENT[k]
            rr = [simulate(cfg, seed=200 + i) for i in range(4)]
            marg.append((f"{k} -> {CURRENT[k]}", agg["good"] - np.mean([x["good"] for x in rr])))
    marg.sort(key=lambda m: -m[1])

    # one lever at a time from the run-11 config
    single = []
    for k in BOOL + ["honest_probs", "supervisor"]:
        cfg = dict(CURRENT); cfg[k] = 1
        single.append((k, simulate(cfg, seed=7)["good"]))
    single.sort(key=lambda m: -m[1])

    f = lambda r: (f"publiées {r['publish']:.0%} | bonnes {r['good']:.0%} | fautives {r['false_share']:.0%} | "
                   f"qualité moy. {r['quality']:.1f} | DA moy. {r['da']:.0f} | Brier {r['brier']:.3f} | "
                   f"{r['cost']:.2f} $/run | {r['minutes']:.0f} min | {r['cost_per_good']:.1f} $/bonne note")
    L = ["# Simulateur v3 — calibré sur le run 11", ""] + post_txt + ["",
         "## Configuration du run 11 (contrôle : doit reproduire ~0 publication, qualité ~66)", f(cur), "",
         "## Meilleure configuration (fautives <= 8 %, Brier <= 0,225)", f(agg), "",
         "| Réglage | Valeur |", "|---|---|"] + [f"| {k} | {v} |" for k, v in bp.items()] + [
         "", "## Valeur de chaque levier (retour à la valeur du run 11, depuis la meilleure config)",
         "| Levier | Bonnes notes perdues |", "|---|---|"] + [
         f"| {LABELS.get(k.split(' ')[0], k)} | {v:+.0%} |" for k, v in marg] + [
         "", "## Chaque levier seul, depuis le run 11", "| Levier | Bonnes notes publiées |", "|---|---|"] + [
         f"| {LABELS.get(k, k)} | {v:.0%} |" for k, v in single]
    txt = "\n".join(L)
    print(txt)
    open(os.path.join(HERE, "stack_sim3_results.md"), "w").write(txt + "\n")


if __name__ == "__main__":
    main()
