"""Validation of stack_sim4: identifiability, posterior predictive check, run-11 → run-12 holdout,
robustness of the lever ranking to the (assumed) lever effect sizes."""
import sys, numpy as np
sys.argv += ["--runs", "2000", "--abc", "15000"]
import stack_sim4 as S

out = ["# Validation du simulateur v4\n"]
post = S.abc()
rng = np.random.default_rng(3)

# 1. identifiability: posterior width / prior width (1 = data taught nothing)
out.append("## 1. Identifiabilité (largeur p10-p90 du posterior / largeur du prior)\n")
for i, k in enumerate(S.KEYS):
    lo, hi = S.PRIOR[k]; w = np.percentile(post[:, i], 90) - np.percentile(post[:, i], 10)
    out.append(f"- {k} : {w / (hi - lo):.2f}")
out.append("")

# 2. posterior predictive check on run 12 (4 breaking topics) and run 11 (6 academic)
def ppc(post, n_rep=2000):
    stats = []
    for _ in range(n_rep):
        p = dict(zip(S.KEYS, post[rng.integers(len(post))]))
        r = S.simulate(S.CURRENT, p, rng, 4, "breaking")
        w = r["ran"]
        stats.append((r["corpus_ok"].sum(), ((r["s"] < 20) | r["fatal"])[w].sum() if w.any() else 0,
                      w.sum(), r["publish"].sum(), r["judged"][w].mean() if w.any() else np.nan))
    return np.array(stats, dtype=float)
st = ppc(post)
out.append("## 2. Contrôle prédictif a posteriori (run 12 : 4 sujets breaking)\n")
out.append(f"- P(corpus OK = 2/4) simulé : {(st[:, 0] == 2).mean():.0%} (observé : 2)")
out.append(f"- P(tous les sujets écrits échouent au DA | 2 écrits) : {((st[:, 1] == st[:, 2]) & (st[:, 2] == 2)).sum() / max((st[:, 2] == 2).sum(), 1):.0%}")
out.append(f"- P(0 publication) : {(st[:, 3] == 0).mean():.0%} (observé : 0)")
q = st[:, 4][~np.isnan(st[:, 4])]
out.append(f"- Qualité jugée moyenne simulée : {np.median(q):.0f} [p10 {np.percentile(q, 10):.0f} – p90 {np.percentile(q, 90):.0f}] (observé : 57)\n")

# 3. holdout: calibrate on run 11 only, predict run 12
post11 = S.abc(use12=False, seed=21)
st11 = ppc(post11)
out.append("## 3. Validation croisée : calibré sur le run 11 seul → prédiction du run 12\n")
out.append(f"- Corpus refusé (moyenne sur 4) : prédit {4 - st11[:, 0].mean():.1f}, observé 2")
q11 = st11[:, 4][~np.isnan(st11[:, 4])]
out.append(f"- Qualité jugée : prédit {np.median(q11):.0f} [p10 {np.percentile(q11, 10):.0f} – p90 {np.percentile(q11, 90):.0f}], observé 57")
out.append(f"- P(0 publication) : prédit {(st11[:, 3] == 0).mean():.0%}, observé 0 publication\n")

# 4. robustness of the leave-one-out ranking to lever effect sizes
out.append("## 4. Robustesse du classement des leviers (efficacités tirées au hasard dans [0,4 ; 1] par levier, 40 tirages)\n")
names = list(S.LEVERS); ranks = []
for t in range(40):
    eff = {k: rng.uniform(0.4, 1.0) for k in names}
    full = S.evaluate({k: 1 for k in names}, post, rng, eff=eff)["good"]
    drop = {k: full - S.evaluate(dict({j: 1 for j in names}, **{k: 0}), post, rng, eff=eff)["good"] for k in names}
    order = sorted(names, key=lambda k: -drop[k]); ranks.append({k: order.index(k) + 1 for k in names})
out.append("| Levier | Rang médian | Rang p10–p90 | Dans le top 4 |\n|---|---|---|---|")
for k in sorted(names, key=lambda k: np.median([r[k] for r in ranks])):
    rr = np.array([r[k] for r in ranks])
    out.append(f"| {k} | {np.median(rr):.0f} | {np.percentile(rr, 10):.0f}–{np.percentile(rr, 90):.0f} | {(rr <= 4).mean():.0%} |")

open("validate_sim4.md", "w").write("\n".join(out) + "\n"); print("\n".join(out))
