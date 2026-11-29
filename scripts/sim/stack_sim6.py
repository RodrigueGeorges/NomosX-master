"""
NomosX simulator v6 — "build until valid" orchestration vs today's "funnel of vetoes".

Today: a linear chain of ~30 steps; any failed check is terminal (refusal / hold), repairs are bounded by a
global budget and clock, and the topic is chosen before anyone checks the evidence exists.
v6 design:
  1. Commit only to answerable topics: probe the evidence surface of ~15 radar candidates (cheap) and commit
     to the 3 whose typed needs (news, official, data, base rate) are coverable.
  2. Every stage has a contract (postcondition) AND a dedicated fixer routed by the failure motif, with its
     own retry budget: missing need -> targeted retrieval of that need; wrong probability -> pin; too long ->
     compress; unsourced number -> source or delete; DA objection -> targeted repair judged by another family;
     quality below the bar -> revise. A topic is dropped only when a contract is impossible after its fixer.
  3. A dropped topic is replaced by the next probed candidate inside the same cycle.
Base rates come from the v5.1 posterior (stack_sim5.abc); fixer success rates are assumptions, swept below.
"""
import os, sys
import numpy as np
sys.argv += ["--abc", "20000"]
import stack_sim5 as S5

HERE = os.path.dirname(os.path.abspath(__file__))
rng = np.random.default_rng(5)
post = S5.abc()
P = {k: post[:, i] for i, k in enumerate(S5.KEYS)}
draw = lambda k, n: P[k][rng.integers(0, len(post), n)]


def committed_topics(n, probe, n_cand=15, k=3):
    """Return per-topic latent quality of committed topics. With probing, pick the top-k of n_cand by
    observed evidence coverage (noisy view of the latent feasibility)."""
    feas = rng.beta(2, 2, (n, n_cand))                     # latent answerability of each candidate
    qwell = draw("q_well", n)[:, None] + 0.5 * (feas - 0.5)
    if not probe:
        idx = rng.integers(0, n_cand, (n, k))
    else:
        obs = feas + rng.normal(0, 0.12, feas.shape)       # cheap probe = noisy measurement
        idx = np.argsort(-obs, axis=1)[:, :k]
    rows = np.arange(n)[:, None]
    return feas[rows, idx].ravel(), np.clip(qwell[rows, idx].ravel(), 0, 1)


def loop(p_ok, fix_p, tries, n):
    """Contract with a fixer: initial pass p_ok, then up to `tries` targeted fixes each succeeding w.p. fix_p."""
    ok = rng.random(n) < p_ok
    for _ in range(tries):
        ok |= (~ok) & (rng.random(n) < fix_p)
    return ok


def run(design, n=20000, fix=1.0, probe=True, plus=False):
    feas, qw = committed_topics(n // 3, probe=(design == "v6" and probe))
    m = len(feas); u = lambda: rng.random(m)
    well = u() < qw
    if design == "v6":
        # question desk with surface check: ill-posed questions are reformulated against the probed evidence
        well |= ~well & (u() < (0.9 if plus else 0.7) * fix)
        needs = loop(0.35 + 0.6 * feas, 0.6 * fix, 2, m)                 # targeted retrieval per missing need
        thesis = needs & loop(0.9, 0.7 * fix, 1, m)                      # forecast-sufficiency contract
        priced = loop(0.9, 0.95 * fix, 1, m)                             # pin the voted probability
        length_ok = loop(0.3, 0.95 * fix, 1, m)                          # compress to the cap
        fab = (u() < draw("fab", m) * 0.45) & ~loop(0.0, 0.9 * fix, 1, m)  # source-or-delete each number
        da_ok = loop(0.55 + 0.3 * feas, 0.6 * fix, 2, m)                 # repair objections, other-family judge
        timely = u() < 0.97
        true_q = draw("q_base", m) + 8 * feas + 6 * da_ok - 6 * fab - 5 * ~well + 3 * plus + rng.normal(0, 4, m)
        q_ok = loop((true_q + rng.normal(0, 4, m)) >= 72, (0.6 if plus else 0.5) * fix, 2 if plus else 1, m)
        true_q = true_q + 3 * (q_ok & (true_q < 72))
        hidden = fab | ~well
        caught = hidden & (u() < 0.85)                                   # contracts + final cross-family judge
        publish = needs & thesis & priced & length_ok & da_ok & timely & q_ok & ~caught
        if plus:   # a topic that dies before the analyst is swapped for the next probed candidate (one swap)
            early = ~(needs & thesis)
            swap_ok = u() < 0.85 * fix * (0.35 + 0.6 * np.median(feas))
            publish = np.where(early, swap_ok & priced & length_ok & da_ok & timely & q_ok & ~caught, publish)
            needs = np.where(early, swap_ok, needs)
    else:  # today's funnel, from the v5.1 calibration (main after #49, fixes partly effective)
        news = u() < 0.3 + 0.4 * feas
        corpus = u() < 0.25 + 0.4 * feas * news
        thesis = corpus & (u() < np.where(news, 0.55, 0.3))
        priced = u() < 0.6
        length_ok = u() < 0.1
        fab = u() < draw("fab", m) * 0.6
        da_ok = u() < 0.5
        timely = u() < 0.7
        true_q = draw("q_base", m) + 8 * feas - 6 * fab - 5 * ~well + rng.normal(0, 4, m)
        publish = thesis & priced & length_ok & da_ok & timely & ((true_q + rng.normal(0, 4, m)) >= 72)
    good = publish & well & ~fab & (true_q >= 65)
    cyc = good.reshape(-1, 3)
    return dict(commit_good=good.mean(), faulty=(publish & ~good).sum() / max(publish.sum(), 1),
                c1=(cyc.sum(1) >= 1).mean(), c2=(cyc.sum(1) >= 2).mean(), c3=(cyc.sum(1) >= 3).mean(),
                per_week=good.mean() * 3 * 7)


def main():
    out = ["# Simulateur v6 — « construire jusqu'à ce que ce soit valide » vs entonnoir de vetos\n",
           "Base : posterior v5.1 (20 000 tirages ABC). 20 000 sujets engagés par configuration.\n",
           "| Architecture | Sujets engagés → bonne note | Fautives parmi publiées | Cycle de 3 : ≥1 bonne | ≥2 | 3/3 | Bonnes/semaine |\n|---|---|---|---|---|---|---|"]
    for name, d, fx, pr in [("Aujourd'hui (entonnoir de vetos)", "now", 1.0, False),
                            ("v6 sans sélection par sondage", "v6", 1.0, False),
                            ("v6 complet", "v6", 1.0, True),
                            ("v6+ (question desk renforcé, boucle qualité x2, rédacteur plus fort, remplacement de sujet)", "v6+", 1.0, True),
                            ("v6+ , correcteurs 30 % moins efficaces", "v6+", 0.7, True),
                            ("v6+ , correcteurs 50 % moins efficaces", "v6+", 0.5, True)]:
        e = run("v6" if d == "v6+" else d, fix=fx, probe=pr, plus=(d == "v6+"))
        out.append(f"| {name} | {e['commit_good']:.0%} | {e['faulty']:.0%} | {e['c1']:.0%} | {e['c2']:.0%} | {e['c3']:.0%} | {e['per_week']:.1f} |")
    # where v6 still loses topics
    out.append("\nVariation de l'efficacité des correcteurs (500 tirages, chaque correcteur entre 40 % et 100 % de son efficacité nominale) :")
    vals = [run("v6", n=3000, fix=rng.uniform(0.4, 1.0), plus=True)["commit_good"] for _ in range(500)]
    out.append(f"bonne note par sujet engagé : médiane {np.median(vals):.0%}, p10 {np.percentile(vals, 10):.0%}, p90 {np.percentile(vals, 90):.0%}.")
    open(os.path.join(HERE, "stack_sim6_results.md"), "w").write("\n".join(out) + "\n")
    print("\n".join(out))


if __name__ == "__main__":
    main()
