"""
NomosX simulator v9 — forecast-accuracy ladder of the advanced forecasting engine.

Question: what does each forecasting technology add, on top of the v2 engine, to the accuracy of the
published probability? Effects are drawn from ranges reported in the 2025-2026 literature (not fitted
on NomosX resolutions, which do not exist yet) and combined with overlap: components that attack the
same error source do not add up fully.

Anchors and sources (ranges, relative error reduction on the Brier gap above the irreducible floor):
  * agentic search vs no search .............. AIA Forecaster (removing search: Brier x3.6 live),
                                                  OpenForesight (retrieval +9-18 % accuracy)
  * linguistic belief state (BLF) ............ ablation: "as impactful as web search access"
  * outside view (similar resolved questions,
    explicit base rates) + market prior ...... Metaculus bot survey (base rates r=+0.38; similar
                                                  questions 34 % of winners vs 0 %); AIA (market ensemble)
  * multi-family decorrelated ensemble ....... Metaculus (86 % of winners aggregate), Mantic
  * hierarchical calibration ................. BLF (+0.98/+1.80 Brier Index), Metaculus (Platt -0.016)
  * outcome-RL forecaster member ............. Foresight-32B (Brier -27 % vs its base), Mantic (+7 pts)
  * quantitative lane (time-series FMs) ...... share of data questions only (Chronos-2 / TimesFM)
Usage: python3 scripts/sim/stack_sim9_forecast.py [--draws 20000]
"""
import os, sys, json
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
DRAWS = int(sys.argv[sys.argv.index("--draws") + 1]) if "--draws" in sys.argv else 20000
rng = np.random.default_rng(9)

FLOOR = (0.055, 0.075)      # irreducible Brier on this question mix (markets/top aggregates sit just above)
B0 = (0.135, 0.160)         # single non-frontier LLM, no search, no calibration

# (key, label, reduction range of the remaining gap, overlap group, share of questions affected, $ per note, min)
COMPONENTS = [
    ("search", "Recherche agentique guidée par la question (v2)", (0.15, 0.30), "evidence", 1.0, 0.25, 6),
    ("belief", "État de croyance mis à jour pas à pas (BLF)", (0.08, 0.20), "evidence", 1.0, 0.10, 4),
    ("outside", "Vue extérieure : questions similaires résolues, fréquences de base, cote de marché", (0.06, 0.15), "prior", 1.0, 0.05, 2),
    ("ensemble", "Ensemble décorrélé de 5 prévisionnistes sur 4 familles", (0.05, 0.12), "aggregation", 1.0, 0.25, 2),
    ("calib", "Calibration hiérarchique par domaine (Platt), bornes", (0.04, 0.12), "calibration", 1.0, 0.0, 0),
    ("rl_member", "Prévisionniste entraîné par RL dans l'ensemble (Foresight-32B, puis modèle maison)", (0.03, 0.10), "aggregation", 1.0, 0.05, 1),
    ("quant", "Voie quantitative : modèles de fondation de séries temporelles (Chronos-2, TimesFM)", (0.10, 0.25), "quant", 0.30, 0.02, 1),
    ("frontier", "Un modèle de pointe de plus dans l'ensemble", (0.03, 0.08), "aggregation", 1.0, 0.15, 0),
]
OVERLAP = 0.25   # within a group, each extra component loses this share of its effect


def ladder(keys, n=DRAWS):
    floor = rng.uniform(*FLOOR, n)
    b0 = rng.uniform(*B0, n)
    gap = b0 - floor
    seen = {}
    remaining = np.ones(n)
    for k, _, (lo, hi), grp, share, _, _ in COMPONENTS:
        if k not in keys:
            continue
        eff = rng.uniform(lo, hi, n) * (1 - OVERLAP) ** seen.get(grp, 0) * share
        seen[grp] = seen.get(grp, 0) + 1
        remaining *= (1 - eff)
    return floor + gap * remaining


def q(v):
    return np.median(v), np.percentile(v, 10), np.percentile(v, 90)


def main():
    out = ["# Simulateur v9 — précision du moteur de prévision, technologie par technologie\n",
           f"{DRAWS:,} tirages. Brier : plus bas = mieux. Repères ForecastBench : superprévisionnistes 0,096, grand public 0,121.\n",
           "| Étape cumulée | Brier médian [p10–p90] | P(Brier ≤ 0,096) | Coût ajouté / note | Minutes ajoutées |\n|---|---|---|---|---|"]
    order = [c[0] for c in COMPONENTS]
    base = ladder([])
    out.append(f"| Un modèle seul, sans recherche | {q(base)[0]:.3f} [{q(base)[1]:.3f}–{q(base)[2]:.3f}] | {(base <= 0.096).mean():.0%} | — | — |")
    keys, res = [], {}
    for k, label, _, _, _, usd, mins in COMPONENTS:
        keys.append(k)
        b = ladder(keys)
        res[k] = q(b)
        out.append(f"| + {label} | {q(b)[0]:.3f} [{q(b)[1]:.3f}–{q(b)[2]:.3f}] | {(b <= 0.096).mean():.0%} | {usd:.2f} $ | {mins} |")
    full = ladder(order)
    out.append("\nCe que coûte le retrait d'une technologie (moteur complet moins une) :\n")
    out.append("| Retirée | Brier médian | Écart |\n|---|---|---|")
    loo = []
    for k, label, *_ in COMPONENTS:
        b = ladder([x for x in order if x != k])
        loo.append((np.median(b) - np.median(full), label, np.median(b)))
    for d, label, m in sorted(loo, reverse=True):
        out.append(f"| {label} | {m:.3f} | +{d:.3f} |")
    text = "\n".join(out) + "\n"
    open(os.path.join(HERE, "stack_sim9_results.md"), "w").write(text)
    json.dump({k: list(v) for k, v in res.items()}, open(os.path.join(HERE, "stack_sim9_results.json"), "w"), indent=1)
    print(text)


if __name__ == "__main__":
    main()
