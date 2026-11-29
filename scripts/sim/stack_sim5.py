"""
NomosX pipeline simulator v5 — full pipe, calibrated on prod runs 11, 12 and 13-17 (export 2026-11-29).

New vs v4: evidence routing (news / official / off-domain flooding), corpus-core and quota refusals,
S39 thesis-sufficiency refusal vs a forecast-sufficiency contract, refusal latency, LLM orchestration
(producer/judge family independence, GLM JSON truncation, final cross-family judge), and lever EFFICACY:
a lever only works on a share of topics unless the fix is consolidated on one branch and verified on a
frozen replay set (runs 12-17 showed P0 fixes shipped but inactive, and fixes split across two branches).

Observed (prod):
  run 11  (6 academic weekly topics): all reach the analyst, quality mean 64.2, DA ~44, 0 published
  run 12  (4 breaking): 2 corpus refusals; 2 written, both fail the DA; quality 55/59; 0 published
  r13-17 (5 breaking forecast): 5/5 refused before the analyst (3 corpus core/quota, 2 S39), 0 news in corpus,
          refusal after 13-28 min
Usage: python3 scripts/sim/stack_sim5.py [--runs 6000] [--abc 40000] [--robust 300]
"""
import json, os, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
arg = lambda k, d: int(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
RUNS, ABC_N, ROBUST = arg("--runs", 6000), arg("--abc", 40000), arg("--robust", 300)

# lever: (dev days, label, already merged on main but unverified in prod?)
LEVERS = {
    "evidence_orchestrator": (3.0, "Orchestrateur de preuves : besoins typés, fiches fournisseurs, sondage-vérification, web sur manque", False),
    "routing_allowlist":     (1.0, "Liste autorisée domaine → fournisseurs (plus de biomédical/ML hors domaine, secours borné)", False),
    "news_lane":             (0.5, "Voie actualité #45/#46/#47 (apitube, bing-news, article déclencheur) — à vérifier en prod", True),
    "composition_contract":  (0.5, "Contrat de composition après scout : refus < 5 min avec motif", False),
    "s39_forecast":          (1.0, "S39 remplacé par un contrat de suffisance prévision", False),
    "question_verifier":     (0.5, "Vérificateur de question durci #12/#21/#36/#43 — à vérifier en prod", True),
    "forecast_pin":          (0.5, "Ballot question + rebind + pin arbitre #41/#47 — à vérifier en prod", True),
    "judge_independence":    (0.5, "Producteur ≠ juge : DA/critique sur DeepSeek (reprendre #29)", False),
    "glm_json_fix":          (0.5, "GLM-5.3 en JSON : budget de raisonnement ou bascule (6 tâches)", False),
    "final_judge":           (0.5, "Juge final Sonnet 5.5 à la barrière", False),
    "number_sanitizer":      (0.0, "Chiffres non sourcés : nettoyage avant DA + gate bloquant #11 — à vérifier", True),
    "time_bounds":           (0.5, "Budgets de temps classement/lecture, synthèse protégée", False),
    "corroboration":         (0.5, "Anti-empoisonnement : ≥2 sources indépendantes pour un fait web clé", False),
    "brief_cap":             (0.5, "Plafond 3 500 mots imposé À LA GÉNÉRATION (la barrière l'exige déjà : canary 10 = 8 770 mots)", False),
    "stage_contracts":       (0.0, "Contrats d'étape à la barrière (forecast_contract, horizon, question affichée) #13 — à vérifier", True),
    "branch_consolidation":  (0.5, "Une seule branche (main), portage des correctifs perdus d'integration", False),
    "frozen_replay":         (1.0, "Jeu figé de 10 sujets rejoué à chaque PR avant canary", False),
}
META = {"branch_consolidation", "frozen_replay"}
NAMES = list(LEVERS)
CURRENT = {k: int(LEVERS[k][2]) for k in NAMES}   # what main has today (merged, unverified)

PRIOR = dict(q_well=(0.2, 0.6), news_base=(0.0, 0.25), route_bad=(0.4, 0.95), c_core=(0.4, 0.9),
             s39_base=(0.1, 0.6), da_base=(25, 50), q_base=(58, 68), fab=(0.3, 0.8), eff_base=(0.3, 0.8))
KEYS = list(PRIOR)


def simulate(cfg, par, rng, n, topic="breaking", gate_bar=72, eff_override=None):
    g = lambda k: par[k] if np.ndim(par[k]) else np.full(n, float(par[k]))
    u = lambda: rng.random(n)
    # efficacy of an ACTIVE lever: low unless consolidated + verified on a frozen replay set
    boost = 0.35 * cfg.get("branch_consolidation", 0) + 0.55 * cfg.get("frozen_replay", 0)
    def L(k):
        if k in META:
            return np.full(n, bool(cfg.get(k, 0)))
        b = eff_override[k] if eff_override is not None and k in eff_override else g("eff_base")
        e = b + (1 - b) * boost
        return np.full(n, bool(cfg.get(k, 0))) & (u() < e)
    A = {k: L(k) for k in NAMES}
    W = lambda k, a, b: np.where(A[k], a, b)
    brk = topic == "breaking"
    minutes = np.zeros(n); cost = np.zeros(n); stage = np.full(n, "published", dtype=object)

    # S0 question
    well = u() < g("q_well")
    caught = A["question_verifier"] & ~well & (u() < 0.7)
    well = well | (caught & (u() < 0.45))
    abandon_q = caught & ~well
    minutes += 1; cost += 0.02

    # S1 evidence routing
    p_news = g("news_base") if brk else np.full(n, 0.3)
    p_news = W("news_lane", np.maximum(p_news, 0.6), p_news)
    p_news = W("evidence_orchestrator", np.maximum(p_news, 0.9), p_news)
    news = u() < p_news
    official = u() < W("evidence_orchestrator", 0.8, W("routing_allowlist", 0.35, 0.15))
    p_off = g("route_bad") if brk else g("route_bad") * 0.3
    p_off = W("routing_allowlist", 0.15, p_off); p_off = W("evidence_orchestrator", 0.05, p_off)
    offdom = u() < p_off
    poisoned = (news | A["evidence_orchestrator"]) & (u() < 0.04) & ~(A["corroboration"] & (u() < 0.85))
    # S1b corpus core / quotas
    p_core = g("c_core") * np.where(offdom, 0.55, 1.0) * np.where(news, 1.15, 0.85) * np.where(official, 1.1, 1.0)
    if not brk: p_core = np.full(n, 0.97)
    core_ok = u() < np.clip(p_core, 0, 0.98)
    needs_ok = news & (official | (u() < 0.5))          # composition contract criterion
    fast_refuse = A["composition_contract"] | A["evidence_orchestrator"]
    # orchestrator re-plans once on unmet needs
    replan = A["evidence_orchestrator"] & ~needs_ok & (u() < 0.6)
    news = news | replan; needs_ok = needs_ok | replan; core_ok = core_ok | (replan & (u() < 0.7))
    corpus_ok = core_ok & (needs_ok | ~fast_refuse)
    # S2 thesis sufficiency
    p_s39 = g("s39_base") * np.where(news, 1.8, 1.0) * np.where(offdom, 0.4, 1.0)
    if not brk: p_s39 = np.full(n, 0.95)
    s39_ok = u() < np.clip(p_s39, 0, 0.97)
    fc_ok = needs_ok & (u() < 0.9)
    thesis_ok = W("s39_forecast", fc_ok | s39_ok, s39_ok)
    # S3 forecast pricing / thesis form
    priced = W("forecast_pin", u() < 0.85, u() < 0.1)
    truncated_arbiter = W("glm_json_fix", u() < 0.02, u() < 0.15)
    priced = priced & ~truncated_arbiter
    fresh = np.clip(np.where(news, 0.75, 0.3) + np.where(official, 0.1, 0) + rng.normal(0, 0.08, n), 0, 1)
    # S4 writer
    words = W("brief_cap", rng.normal(3300, 500, n), rng.normal(11000, 2000, n))
    time_over = u() < W("time_bounds", 0.08, 0.4)
    fab = u() < np.clip(g("fab") * (1 - 0.4 * fresh) * np.where(offdom, 1.3, 1.0), 0, 1)
    fab = fab & ~(A["number_sanitizer"] & (u() < 0.85))
    fab = fab | poisoned
    # S5 red team: same-family judge misses defects (correlated blind spots)
    detect = W("judge_independence", 0.85, 0.55)
    s = (g("da_base") + 18 * (fresh - 0.3) + 10 * priced - 25 * (fab & (u() < detect)) - 6 * (words / 10000)
         - 6 * time_over - 8 * ~well + rng.normal(0, 9, n))
    s = np.clip(s, 0, 100)
    fatal = u() < 1 / (1 + np.exp((s - 22) / 5))
    series = u() < 0.85
    true_q = (g("q_base") + 10 * (fresh - 0.3) + 7 * priced + 0.18 * (s - 35) - 6 * fab + 3 * series
              - 5 * ~well - 3 * time_over - 6 * offdom + rng.normal(0, 5, n))
    judged = true_q + rng.normal(0, 4, n)
    # S6 barrier (+ final cross-family judge catches hidden defects)
    hidden = fab | ~well | ~priced
    fj_block = A["final_judge"] & hidden & (u() < 0.6)
    over_cap = ~A["brief_cap"] & (u() < 0.9)            # gate word cap without a generation-side cap
    contract_block = A["stage_contracts"] & ((~priced & (u() < 0.95)) | (fab & (u() < 0.5)) | (~well & (u() < 0.5)) | over_cap)
    timeout = u() < W("time_bounds", 0.03, 0.3)          # canary 9: 143 min, FATAL deadline in the tail
    reached = ~abandon_q & corpus_ok & thesis_ok
    publish = reached & ~timeout & priced & series & ~fatal & (s >= 20) & (judged >= gate_bar) & ~fj_block & ~contract_block
    good = well & ~fab & priced & (true_q >= 65) & ~offdom

    stage[abandon_q] = "S0 question"
    m = (stage == "published") & ~corpus_ok; stage[m] = "S1 corpus/routage"
    m = (stage == "published") & ~thesis_ok; stage[m] = "S2 suffisance thèse"
    m = (stage == "published") & timeout & reached; stage[m] = "S4 délai dépassé"
    m = (stage == "published") & ~priced; stage[m] = "S3 prévision non chiffrée"
    m = (stage == "published") & (fatal | (s < 20)); stage[m] = "S5 contre-analyse"
    m = (stage == "published") & ~publish; stage[m] = "S6 barrière"
    # latency & cost: refusals before analyst take 13-28 min today, <5 with a fast contract
    pre = ~reached & ~abandon_q
    minutes += np.where(pre, np.where(fast_refuse & ~corpus_ok, 4, W("time_bounds", 10, 20)), 0)
    minutes += np.where(reached, W("time_bounds", 60, 120) - W("brief_cap", 10, 0), 0)
    cost += np.where(pre, 0.03, 0) + np.where(reached, W("time_bounds", 1.3, 1.8), 0) + A["final_judge"] * reached * 0.08
    return dict(publish=publish, good=good & publish, faulty=publish & ~good, stage=stage, s=s,
                judged=judged, reached=reached, news=news, corpus_ok=corpus_ok, thesis_ok=thesis_ok,
                abandon=abandon_q, minutes=minutes, cost=cost, fatal=fatal)


def abc(seed=7):
    rng = np.random.default_rng(seed)
    lo = np.array([PRIOR[k][0] for k in KEYS]); hi = np.array([PRIOR[k][1] for k in KEYS])
    th = lo + (hi - lo) * rng.random((ABC_N, len(KEYS)))
    out = []
    cfg11 = dict(CURRENT, news_lane=0, question_verifier=0, forecast_pin=0, number_sanitizer=0, brief_cap=0, stage_contracts=0)
    for row in th:
        p = dict(zip(KEYS, row))
        r11 = simulate(cfg11, p, rng, 30, "academic")
        r12 = simulate(cfg11, p, rng, 30, "breaking")
        r17 = simulate(cfg11, p, rng, 30, "breaking")   # same config: fixes after #24 not in prod yet
        cfgC = dict(CURRENT, stage_contracts=1, news_lane=1, forecast_pin=1)
        rC = simulate(cfgC, p, rng, 30, "breaking")
        w12 = r12["reached"]
        if w12.sum() < 2: continue
        d = (abs(r11["reached"].mean() - 1.0) / 0.15 + abs(r11["judged"][r11["reached"]].mean() - 64.2) / 5
             + abs(r11["s"].mean() - 44) / 8
             + abs((~r12["corpus_ok"]).mean() - 0.5) / 0.25
             + abs(((r12["s"] < 20) | r12["fatal"])[w12].mean() - 1.0) / 0.4
             + abs(r12["judged"][w12].mean() - 57) / 6
             + abs((~r17["reached"]).mean() - 1.0) / 0.12 + abs(r17["news"].mean() - 0.0) / 0.12
             + abs(rC["reached"].mean() - 0.67) / 0.25
             + (r11["publish"].mean() + r12["publish"].mean() + r17["publish"].mean() + rC["publish"].mean()) / 0.1)
        out.append((d, row))
    out.sort(key=lambda x: x[0])
    return np.array([r for _, r in out[: max(200, len(out) // 100)]])


def evaluate(cfg, post, rng, gate_bar=72, eff_override=None, n=None):
    n = n or RUNS
    idx = rng.integers(0, len(post), n)
    par = {k: post[idx, i] for i, k in enumerate(KEYS)}
    r = simulate(cfg, par, rng, n, "breaking", gate_bar, eff_override)
    good = r["good"].mean()
    stages = {k: float((r["stage"] == k).mean()) for k in
              ["S0 question", "S1 corpus/routage", "S2 suffisance thèse", "S4 délai dépassé", "S3 prévision non chiffrée",
               "S5 contre-analyse", "S6 barrière", "published"]}
    return dict(publish=r["publish"].mean(), good=good,
                faulty=r["faulty"].sum() / max(r["publish"].sum(), 1), reached=r["reached"].mean(),
                minutes=r["minutes"].mean(), cost=r["cost"].mean(), stages=stages,
                p_cycle=1 - (1 - good) ** 3, per_week=good * 3 * 7,
                cost_per_good=r["cost"].sum() / max(r["good"].sum(), 1))


def main():
    post = abc()
    rng = np.random.default_rng(11)
    out = ["# Simulateur v5.1 — pipe complet, calibré sur la prod (runs 11, 12, 13-17) + canaries 9-10\n",
           f"Calibration ABC : {ABC_N:,} tirages, {len(post)} retenus. Évaluation : {RUNS:,} sujets simulés par configuration.\n",
           "Posterior (médiane [p10–p90]) : " + ", ".join(
               f"{k} {np.median(post[:, i]):.2f} [{np.percentile(post[:, i], 10):.2f}–{np.percentile(post[:, i], 90):.2f}]"
               for i, k in enumerate(KEYS)) + "\n"]
    full = {k: 1 for k in NAMES}
    base, allv = evaluate(CURRENT, post, rng), evaluate(full, post, rng)
    hdr = ("| Config | Atteint l'analyste | Publiées | Bonnes | Part fautive | ≥1 bonne/cycle de 3 | Bonnes/semaine (1 cycle/j) | min/sujet | $/sujet | $/bonne note |\n"
           "|---|---|---|---|---|---|---|---|---|---|")
    row = lambda name, e: (f"| {name} | {e['reached']:.0%} | {e['publish']:.0%} | {e['good']:.0%} | {e['faulty']:.0%} | "
                           f"{e['p_cycle']:.0%} | {e['per_week']:.1f} | {e['minutes']:.0f} | {e['cost']:.2f} | "
                           f"{e['cost_per_good']:.1f} |")
    out += ["## Actuel (main, correctifs non vérifiés) vs plan complet\n", hdr, row("Actuel (main)", base),
            row("Plan complet", allv), ""]
    out += ["## Où meurent les sujets\n", "| Étape | Actuel | Plan complet |\n|---|---|---|"]
    out += [f"| {k} | {base['stages'][k]:.0%} | {allv['stages'][k]:.0%} |" for k in base["stages"]] + [""]

    # greedy roadmap: gain in good notes per dev-day, faulty share must stay ≤ 10 %
    chosen, cfg, steps, cur = [], dict(CURRENT), [], base
    todo = [k for k in NAMES if not cfg.get(k)]
    while todo:
        best = None
        for k in todo:
            e = evaluate(dict(cfg, **{k: 1}), post, rng, n=3000)
            days = max(LEVERS[k][0], 0.25)
            score = (e["good"] - cur["good"]) / days - max(0, e["faulty"] - 0.10)
            if best is None or score > best[0]: best = (score, k, e)
        _, k, e = best; todo.remove(k); cfg[k] = 1; cur = e; steps.append((k, e))
    out += ["## Feuille de route (ordre glouton : bonnes notes gagnées par jour de dev, part fautive ≤ 10 %)\n",
            "| # | Levier | Jours (cumul) | Atteint l'analyste | Bonnes | Fautives | Bonnes/semaine | min/sujet |\n|---|---|---|---|---|---|---|---|"]
    cum = 0
    for i, (k, e) in enumerate(steps, 1):
        cum += LEVERS[k][0]
        out.append(f"| {i} | {LEVERS[k][1]} | {LEVERS[k][0]} ({cum}) | {e['reached']:.0%} | {e['good']:.0%} | "
                   f"{e['faulty']:.0%} | {e['per_week']:.1f} | {e['minutes']:.0f} |")
    out.append("")

    # leave-one-out from full plan
    loo = {k: evaluate(dict(full, **{k: 0}), post, rng, n=4000) for k in NAMES}
    out += ["## Si on retire un levier du plan complet\n", "| Levier retiré | Bonnes | Écart | Fautives |\n|---|---|---|---|"]
    for k, e in sorted(loo.items(), key=lambda kv: kv[1]["good"]):
        out.append(f"| {k} | {e['good']:.0%} | {e['good'] - allv['good']:+.0%} | {e['faulty']:.0%} |")
    out.append("")

    # robustness: per-lever efficacy drawn at random, ROBUST draws
    ranks, goods, faults = [], [], []
    for t in range(ROBUST):
        effo = {k: rng.uniform(0.2, 0.8) for k in NAMES}
        e_full = evaluate(full, post, rng, eff_override=effo, n=2000)
        goods.append(e_full["good"]); faults.append(e_full["faulty"])
        if t < 60:
            drops = {k: e_full["good"] - evaluate(dict(full, **{k: 0}), post, rng, eff_override=effo, n=2000)["good"]
                     for k in NAMES if k not in META}
            order = sorted(drops, key=lambda k: -drops[k]); ranks.append({k: order.index(k) + 1 for k in order})
    out += [f"## Robustesse ({ROBUST} tirages : efficacité de base de chaque levier tirée dans [0,2 ; 0,8] avant consolidation et rejeu figé)\n",
            f"Plan complet — bonnes notes : médiane {np.median(goods):.0%} [p10 {np.percentile(goods, 10):.0%} – p90 {np.percentile(goods, 90):.0%}] ; "
            f"part fautive médiane {np.median(faults):.0%} [p90 {np.percentile(faults, 90):.0%}]\n",
            "| Levier | Rang médian | p10–p90 | Top 4 |\n|---|---|---|---|"]
    for k in sorted(ranks[0], key=lambda k: np.median([r[k] for r in ranks])):
        rr = np.array([r[k] for r in ranks])
        out.append(f"| {k} | {np.median(rr):.0f} | {np.percentile(rr, 10):.0f}–{np.percentile(rr, 90):.0f} | {(rr <= 4).mean():.0%} |")
    out.append("")

    # sensitivity: which uncertain parameter drives the full-plan outcome
    idx = rng.integers(0, len(post), 400); sens = []
    for i in idx:
        p = dict(zip(KEYS, post[i])); r = simulate(full, p, rng, 300, "breaking")
        sens.append([*post[i], r["good"].mean()])
    sens = np.array(sens)
    from numpy import corrcoef
    def spearman(a, b):
        ra, rb = a.argsort().argsort(), b.argsort().argsort(); return corrcoef(ra, rb)[0, 1]
    out += ["## Sensibilité du plan complet aux paramètres incertains (Spearman avec % de bonnes notes)\n",
            "| Paramètre | ρ |\n|---|---|"]
    for i, k in enumerate(KEYS):
        out.append(f"| {k} | {spearman(sens[:, i], sens[:, -1]):+.2f} |")
    out.append("")

    # barrier threshold under the full plan
    out += ["## Seuil de la barrière (plan complet)\n", "| Seuil | Publiées | Bonnes | Fautives |\n|---|---|---|---|"]
    for th in (66, 68, 70, 72, 74, 76):
        e = evaluate(full, post, rng, gate_bar=th, n=4000)
        out.append(f"| {th} | {e['publish']:.0%} | {e['good']:.0%} | {e['faulty']:.0%} |")
    total = ABC_N * 90 + (2 + len(steps) * len(NAMES)) * 3000 + len(NAMES) * 4000 + ROBUST * 2000 + 60 * 14 * 2000 + 400 * 300 + 6 * 4000
    out.append(f"\nSujets simulés au total : ~{total / 1e6:.1f} millions.")
    open(os.path.join(HERE, "stack_sim5_results.md"), "w").write("\n".join(out) + "\n")
    print("\n".join(out))


if __name__ == "__main__":
    main()
