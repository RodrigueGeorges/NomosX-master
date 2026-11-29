"""
NomosX pipeline simulator v4 — stage-by-stage model of WHERE a topic dies, calibrated on runs 11-12.

v3 modelled global quality levers. v4 models the publication pipeline as a chain of agent
contracts, each with its own failure hazard, so we can test agent/architecture changes:

  S0 question desk   -> well-posed forecastQuestion (future horizon, on-signal, p not trivial)
  S1 corpus          -> sufficient + fresh evidence for a breaking topic
  S2 thesis          -> thesis = P(forecastQuestion), not a descriptive backdrop
  S3 writer          -> length, fabricated / unsourced numbers, time budget
  S4 red team (DA)   -> strength, fatal objections, repair dynamics
  S5 quant floor     -> >= 1 real series
  S6 swarm           -> healthy election (>=2 votes, >=2 families per link)
  S7 gate            -> quality >= bar, no fatal, DA strength >= 20, series, thesis adhered

Hidden truth per topic: a note is GOOD if the question is well-posed, no fabricated number
survives, the thesis answers the forecast question and true quality >= 65. Published but not
good = FAULTY. Calibration: rejection ABC against runs 11 (academic weekly topics) and 12
(breaking topics). Samples are tiny (10 pipelines): read the outputs as orders of magnitude.

Usage: python3 scripts/sim/stack_sim4.py [--runs 4000] [--abc 30000]
"""
import json, os, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
arg = lambda k, d: int(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
RUNS, ABC_N = arg("--runs", 4000), arg("--abc", 30000)

# ── levers = agent / architecture changes, with dev effort (days) ────────────────────────
LEVERS = {
    "det_guards":       (0.5, "Gardes déterministes de question : horizon futur (date du jour injectée), sujet du signal présent, p estimé ∈ [0,15 ; 0,85]"),
    "question_desk":    (2.0, "Agent « bureau des questions » : 3 candidates, vérificateur d'une autre famille, choix par un juge distinct"),
    "news_lane":        (2.0, "Voie actualité : SearXNG auto-hébergé + quota de sources récentes (< 18 mois) pour les sujets breaking"),
    "fq_scout":         (1.0, "Scout piloté par la forecastQuestion et ses moteurs (plus par la question de recherche)"),
    "relevance_fix":    (0.5, "Filtre de pertinence : 0 résultat → replanification, jamais « top 50 »"),
    "forecast_thesis":  (1.5, "Thèse T1 = P(forecastQuestion) liée par le juge d'hypothèses ; substitution contrôlée contre la forecastQuestion"),
    "brief_cap":        (0.5, "Format brief plafonné à 3 500 mots, budget temps réservé à la synthèse prospective"),
    "number_sanitizer": (1.0, "Nettoyeur de chiffres avant le DA : tout nombre non sourcé est sourcé ou supprimé"),
    "outline_redteam":  (1.5, "Red team sur le plan (thèse, moteurs, chiffres prévus) avant rédaction"),
    "surgical_repair":  (1.5, "Réparation chirurgicale : patchs ciblés sur les objections, re-DA seulement sur les passages modifiés"),
    "computed_conf":    (0.5, "Confiance et couverture calculées (pas auto-déclarées) dans l'encadré méthode"),
    "quant_coverage":   (1.0, "Planificateur de données : série DBnomics/Eurostat trouvée pour tout sujet (budgets, dépenses…)"),
    "stage_contracts":  (1.0, "Contrats d'étape vérifiés par la barrière (déterministe) : thesis.origin=forecast, horizon futur, p ∈ [0,1 ; 0,9], 0 chiffre non sourcé, ≥1 série, mots ≤ plafond"),
    "swarm_floor":      (0.5, "Swarm : relance du prévisionniste manquant au lieu de sauter l'élection"),
}
CURRENT = {k: 0 for k in LEVERS}  # run-12 configuration


# ── calibration parameters (ABC) ──────────────────────────────────────────────────────────
PRIOR = dict(q_well=(0.15, 0.55),    # P(question well-posed) from the current EIC verifier
             c_break=(0.25, 0.75),   # P(corpus sufficient) for breaking topics, current scout
             da_base=(20, 50),       # DA strength baseline
             q_base=(50, 68),        # judged quality baseline
             fab=(0.3, 0.9))         # P(writer fabricates / leaves unsourced numbers)
KEYS = list(PRIOR)


def simulate(cfg, par, rng, n, topic="breaking", gate_bar=72, eff=1.0):
    """Return dict of per-topic arrays. par: dict of arrays (one draw per topic) or scalars."""
    g = lambda k: par[k] if np.ndim(par[k]) else np.full(n, par[k])
    u = lambda: rng.random(n)
    # eff < 1: a delivered lever only works on a share of topics (run 12: P0-A/P0-B shipped, ineffective)
    effk = (lambda k: eff.get(k, 1.0)) if isinstance(eff, dict) else (lambda k: eff)
    L = {k: (np.full(n, bool(cfg.get(k, 0))) & (rng.random(n) < effk(k))) for k in LEVERS}
    W = lambda k, a, b: np.where(L[k], a, b)
    cost = np.zeros(n); minutes = np.zeros(n); stage = np.full(n, "published", dtype=object)

    # S0 question desk
    pw = g("q_well").copy()
    pw = W("question_desk", 1 - (1 - pw) * 0.35, pw)
    well = u() < pw
    caught = np.zeros(n, bool)
    caught |= L["det_guards"] & (~well) & (u() < 0.65)        # past horizon / trivial p / off-signal
    caught |= L["question_desk"] & (~well) & (u() < 0.6)
    reform_ok = caught & (u() < 0.45)                            # one reformulation
    well = well | reform_ok
    abandoned_q = caught & ~reform_ok
    cost += 0.01 + 0.02 * L["question_desk"]; minutes += 1

    # S1 corpus
    pc = g("c_break") if topic == "breaking" else np.full(n, 0.95)
    pc = np.minimum(0.97, pc + 0.30 * L["news_lane"] + 0.10 * L["fq_scout"] + 0.05 * L["relevance_fix"])
    corpus_ok = u() < pc
    fresh = (0.3 if topic == "breaking" else 0.7) + 0.35 * L["news_lane"] * (topic == "breaking") + 0.1 * L["fq_scout"]
    fresh = np.clip(fresh + rng.normal(0, 0.1, n), 0, 1)
    noise_src = 0.25 * (~L["relevance_fix"])                  # junk kept by the "top 50" fallback

    # S2 thesis
    thesis_fc = u() < W("forecast_thesis", 0.9, 0.08)

    # S3 writer
    words = W("brief_cap", rng.normal(3200, 600, n), rng.normal(11500, 2000, n))
    pfab = g("fab") * (1 - 0.35 * fresh) * W("brief_cap", 0.75, 1) * W("outline_redteam", 0.7, 1)
    fab = u() < np.clip(pfab, 0, 1)
    fab &= ~L["number_sanitizer"] | (u() < 0.15)
    time_overrun = u() < W("brief_cap", 0.10, 0.45)     # pass-3 downgraded (run 12: drone)
    selfcert = u() < W("computed_conf", 0.05, 0.4)      # "High confidence" vs 37 % full text

    # S4 red team
    s = (g("da_base") + 18 * (fresh - 0.3) + 10 * thesis_fc - 28 * fab - 7 * (words / 10000) - 10 * selfcert
         - 8 * noise_src - 6 * time_overrun + 9 * (~well) * -1 + 8 * L["outline_redteam"] + rng.normal(0, 9, n))
    for _ in range(2):                                           # up to 2 repair rounds
        need = (s < 40) & corpus_ok
        delta = W("surgical_repair", rng.normal(8, 6, n), rng.normal(-8, 6, n))  # run 12: 36→20→16
        s = np.where(need, s + delta, s)
        fab &= ~(L["surgical_repair"] & need & (u() < 0.5))
    s = np.clip(s, 0, 100)
    fatal = u() < 1 / (1 + np.exp((s - 22) / 5))

    # S5 quant / S6 swarm
    series = u() < W("quant_coverage", 0.92, 0.5)
    swarm_ok = u() < W("swarm_floor", 0.95, 0.55)

    # S7 judged quality vs hidden truth
    true_q = (g("q_base") + 10 * (fresh - 0.3) + 7 * thesis_fc + 0.18 * (s - 35) - 6 * fab + 3 * series
              + 2 * swarm_ok - 5 * (~well) - 3 * time_overrun + rng.normal(0, 5, n))
    judged = true_q + rng.normal(0, 4, n)
    thesis_check = thesis_fc | ~L["forecast_thesis"]             # check only enforced once wired
    # the old substitution check compares to the research question → lets descriptive theses pass
    # stage contracts: deterministic, so not subject to `eff` — they catch levers that shipped but did not work
    if cfg.get("stage_contracts"):
        defect = (~well & (u() < 0.8)) | (fab & (u() < 0.85)) | ~thesis_fc
        contract_ok = ~defect
    else:
        contract_ok = np.ones(n, bool)
    publish = contract_ok & (~abandoned_q) & corpus_ok & series & ~fatal & (s >= 20) & (judged >= gate_bar) & thesis_check
    good = well & ~fab & thesis_fc & (true_q >= 65)

    # stage of death (first failing contract) and cost/time
    stage[abandoned_q] = "S0 question"
    m = (stage == "published") & ~corpus_ok; stage[m] = "S1 corpus"
    m = (stage == "published") & (fatal | (s < 20)); stage[m] = "S4 red team"
    m = (stage == "published") & ~series; stage[m] = "S5 quant"
    m = (stage == "published") & ~thesis_check; stage[m] = "S2 thesis"
    m = (stage == "published") & ~contract_ok; stage[m] = "S7 contracts"
    m = (stage == "published") & ~publish; stage[m] = "S7 quality"
    ran = ~abandoned_q & corpus_ok
    cost += np.where(abandoned_q, 0, np.where(corpus_ok, 0.30, 0.01))
    minutes += np.where(abandoned_q, 0, np.where(corpus_ok, 62 - 18 * L["brief_cap"] - 8 * L["fq_scout"], 14))
    cost += ran * (0.04 * L["outline_redteam"] + 0.02 * L["number_sanitizer"])
    return dict(publish=publish, good=good, faulty=publish & ~good, stage=stage, s=s, judged=judged,
                corpus_ok=corpus_ok, fatal=fatal, abandoned=abandoned_q, cost=cost, minutes=minutes, ran=ran)


# ── ABC calibration on observed runs 11 and 12 ────────────────────────────────────────────
# run 12 (breaking, 4 dispatched): 0/4 question abandoned, 2/4 corpus refused, of 2 written:
#   DA fails 2/2 (reject fatal 3; revise 16 → cap), quality 55 & 59, 0 published
# run 11 (academic weekly, 6 pipelines): quality mean 64.2, DA strength mean ~44, 0 published
def abc(use12=True, seed=7):
    rng = np.random.default_rng(seed)
    lo = np.array([PRIOR[k][0] for k in KEYS]); hi = np.array([PRIOR[k][1] for k in KEYS])
    th = lo + (hi - lo) * rng.random((ABC_N, len(KEYS)))
    acc = []
    for row in th:
        p = dict(zip(KEYS, row))
        r12 = simulate(CURRENT, p, rng, 40, "breaking")
        r11 = simulate(CURRENT, p, rng, 40, "academic")
        w12 = r12["ran"]
        if w12.sum() < 3: continue
        d12 = (abs(r12["corpus_ok"].mean() - 0.5) / 0.2
             + abs(((r12["s"] < 20) | r12["fatal"])[w12].mean() - 1.0) / 0.35
             + abs(r12["judged"][w12].mean() - 57) / 6 + r12["publish"].mean() / 0.15)
        d = (use12 * d12
             + abs(r11["judged"].mean() - 64.2) / 5
             + abs(r11["s"].mean() - 44) / 8
             + r11["publish"].mean() / 0.15)
        acc.append((d, row))
    acc.sort(key=lambda x: x[0])
    post = np.array([r for _, r in acc[: max(150, len(acc) // 100)]])
    return post


def evaluate(cfg, post, rng, topic="breaking", gate_bar=72, eff=1.0):
    idx = rng.integers(0, len(post), RUNS)
    par = {k: post[idx, i] for i, k in enumerate(KEYS)}
    r = simulate(cfg, par, rng, RUNS, topic, gate_bar, eff)
    pub = r["publish"].mean()
    stages = {k: float((r["stage"] == k).mean()) for k in
              ["S0 question", "S1 corpus", "S2 thesis", "S4 red team", "S5 quant", "S7 contracts", "S7 quality", "published"]}
    p_cycle = 1 - (1 - (r["publish"] & r["good"]).mean()) ** 3
    return dict(publish=pub, good=(r["publish"] & r["good"]).mean(),
                faulty_share=(r["faulty"].sum() / max(r["publish"].sum(), 1)),
                cost=r["cost"].mean(), minutes=r["minutes"].mean(), stages=stages,
                p_cycle_good=p_cycle,
                cost_per_good=r["cost"].sum() / max((r["publish"] & r["good"]).sum(), 1))


def main():
    post = abc()
    rng = np.random.default_rng(11)
    out = ["# Simulateur v4 — modèle par étapes (calibré runs 11-12)\n"]
    out.append("Posterior (médiane [p10-p90]) : " + ", ".join(
        f"{k} {np.median(post[:, i]):.2f} [{np.percentile(post[:, i], 10):.2f}-{np.percentile(post[:, i], 90):.2f}]"
        for i, k in enumerate(KEYS)) + "\n")

    base = evaluate(CURRENT, post, rng)
    full = evaluate({k: 1 for k in LEVERS}, post, rng)

    # greedy roadmap: add the lever with best (good-notes gain) / effort, faulty share must stay ≤ 12 %
    chosen, cfg, steps = [], dict(CURRENT), []
    cur = base
    while len(chosen) < len(LEVERS):
        best = None
        for k in LEVERS:
            if k in chosen: continue
            c2 = dict(cfg, **{k: 1}); e = evaluate(c2, post, rng)
            gain = (e["good"] - cur["good"]) / LEVERS[k][0]
            pen = max(0, e["faulty_share"] - 0.12)
            score = gain - pen
            if best is None or score > best[0]: best = (score, k, e)
        _, k, e = best
        chosen.append(k); cfg[k] = 1; cur = e
        steps.append((k, e))

    # leave-one-out from the full bundle: what breaks if we skip a lever
    loo = {k: evaluate(dict({j: 1 for j in LEVERS}, **{k: 0}), post, rng) for k in LEVERS}

    def row(name, e):
        return (f"| {name} | {e['publish']:.0%} | {e['good']:.0%} | {e['faulty_share']:.0%} | "
                f"{e['p_cycle_good']:.0%} | ${e['cost']:.2f} | {e['minutes']:.0f} |")
    hdr = "| Config | Publiées | Bonnes | Part fautive | ≥1 bonne / cycle de 3 | Coût/sujet | min/sujet |\n|---|---|---|---|---|---|---|"
    out += ["## Actuel vs ensemble complet\n", hdr, row("Actuel (run 12)", base), row("Tout l'ensemble", full), ""]

    out.append("## Robustesse : part des sujets où chaque levier livré fonctionne vraiment\n")
    out.append("(run 12 : P0-A et P0-B livrés mais inopérants → l'efficacité réelle d'un levier n'est pas 100 %)\n")
    out.append(hdr)
    for eff in (1.0, 0.8, 0.6):
        out.append(row(f"Ensemble, efficacité {eff:.0%}", evaluate({k: 1 for k in LEVERS}, post, rng, eff=eff)))
        out.append(row(f"Ensemble sans contrats, efficacité {eff:.0%}", evaluate(dict({k: 1 for k in LEVERS}, stage_contracts=0), post, rng, eff=eff)))
    order = [k for k, _ in steps]
    for n_l in (4, 6, 8, 9):
        e = evaluate({k: 1 for k in order[:n_l]}, post, rng, eff=0.7)
        out.append(row(f"{n_l} premiers leviers, efficacité 70 %", e))
    out.append("")

    out.append("## Où meurent les sujets (part des sujets lancés)\n")
    out.append("| Étape | Actuel | Ensemble |\n|---|---|---|")
    for st in base["stages"]:
        out.append(f"| {st} | {base['stages'][st]:.0%} | {full['stages'][st]:.0%} |")
    out.append("")

    out.append("## Feuille de route (ordre glouton : gain de bonnes notes par jour de dev)\n")
    out.append("| # | Levier | Jours | Bonnes | Part fautive | ≥1 bonne / cycle |\n|---|---|---|---|---|---|")
    cum = 0
    for i, (k, e) in enumerate(steps, 1):
        cum += LEVERS[k][0]
        out.append(f"| {i} | {LEVERS[k][1]} | {LEVERS[k][0]} (cumul {cum}) | {e['good']:.0%} | {e['faulty_share']:.0%} | {e['p_cycle_good']:.0%} |")
    out.append("")

    out.append("## Si on saute un levier (depuis l'ensemble complet)\n")
    out.append("| Levier retiré | Bonnes | Part fautive |\n|---|---|---|")
    for k, e in sorted(loo.items(), key=lambda kv: kv[1]["good"]):
        out.append(f"| {k} | {e['good']:.0%} ({e['good'] - full['good']:+.0%}) | {e['faulty_share']:.0%} |")
    out.append("")

    out.append("## Seuil de la barrière (ensemble complet)\n")
    out.append("| Seuil | Publiées | Bonnes | Part fautive |\n|---|---|---|---|")
    for th in (66, 68, 70, 72, 74, 76):
        e = evaluate({k: 1 for k in LEVERS}, post, rng, gate_bar=th)
        out.append(f"| {th} | {e['publish']:.0%} | {e['good']:.0%} | {e['faulty_share']:.0%} |")

    open(os.path.join(HERE, "stack_sim4_results.md"), "w").write("\n".join(out) + "\n")
    print("\n".join(out))


if __name__ == "__main__":
    main()
