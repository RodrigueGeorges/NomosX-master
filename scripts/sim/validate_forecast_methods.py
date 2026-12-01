"""
Empirical check of NomosX's forecast aggregation and calibration code on REAL resolved forecasts.

Data: ForecastBench 2024-07-21 superforecaster individual forecasts (public dataset,
github.com/forecastingresearch/forecastbench-datasets) joined with the official resolution set.
Forecasters are humans, not LLMs: this validates the aggregation/calibration MATH NomosX applies to its
forecaster votes (ports of lib/agent/leap-aggregation.ts poolForecasts, the [0.05, 0.95] clamp of
agentic-forecasters.ts and lib/agent/platt-calibration.ts fitPlatt), not LLM skill.

Usage: python3 scripts/sim/validate_forecast_methods.py <path to forecastbench-datasets checkout>
"""
import json, os, sys, collections
import numpy as np

ROOT = sys.argv[1] if len(sys.argv) > 1 else "/home/claude/data/fb"
HERE = os.path.dirname(os.path.abspath(__file__))
rng = np.random.default_rng(7)
EPS = 1e-4


# ── faithful ports of the NomosX TypeScript ─────────────────────────────────────────────────────────────
def to_lo(p):
    p = np.clip(p, EPS, 1 - EPS)
    return np.log(p / (1 - p))


def from_lo(x):
    return 1 / (1 + np.exp(-x))


def nomosx_pool(probs, confidences):
    """leap-aggregation.ts poolForecasts: confidence weights clamped to [20,95], log-odds mean, 2-dp
    rounding; then agentic-forecasters.ts clamps the question forecast to [0.05, 0.95]."""
    w = np.clip(confidences, 20, 95)
    p = from_lo(np.sum(w / w.sum() * to_lo(probs)))
    p = round(float(p) * 100) / 100
    return min(0.95, max(0.05, p))


def fit_platt(p, y, min_samples=30):
    """platt-calibration.ts fitPlatt: GD on log-loss, lr .05, L2 .01 toward identity, 400 epochs."""
    if len(p) < min_samples:
        return None
    a, b = 1.0, 0.0
    x = to_lo(np.asarray(p)); y = np.asarray(y, float)
    for _ in range(400):
        pred = 1 / (1 + np.exp(-(a * x + b)))
        err = pred - y
        ga = np.mean(err * x) + 0.01 * (a - 1)
        gb = np.mean(err) + 0.01 * b
        a -= 0.05 * ga; b -= 0.05 * gb
    if not np.isfinite(a) or abs(a) > 10 or abs(b) > 5:
        return None
    return a, b


def apply_platt(p, ab):
    if ab is None:
        return np.clip(p, EPS, 1 - EPS)
    return from_lo(ab[0] * to_lo(p) + ab[1])


# ── data ────────────────────────────────────────────────────────────────────────────────────────────────
def load():
    fc = json.load(open(f"{ROOT}/datasets/forecast_sets/2024-07-21/2024-07-21.ForecastBench.human_super_individual.json"))["forecasts"]
    res = json.load(open(f"{ROOT}/datasets/resolution_sets/2024-07-21_resolution_set.json"))["resolutions"]
    key = lambda x: (json.dumps(x["id"]), x["resolution_date"], json.dumps(x["direction"]))
    rk = {key(x): x for x in res}
    final = {}
    for x in res:   # market questions: forecasts carry no date — use the final resolved outcome
        if x["resolved"] and x["resolved_to"] in (0.0, 1.0):
            k = json.dumps(x["id"])
            if k not in final or x["resolution_date"] > final[k]["resolution_date"]:
                final[k] = x
    qs = collections.defaultdict(list)
    meta = {}
    for f in fc:
        r = rk.get(key(f))
        if r is None and f["resolution_date"] is None:
            r = final.get(json.dumps(f["id"]))
        if r is None or r["resolved_to"] not in (0.0, 1.0):
            continue
        k = key(f)
        qs[k].append(float(f["forecast"]))
        meta[k] = (f["source"], int(r["resolved_to"]))
    keys = [k for k in qs if len(qs[k]) >= 4]
    return keys, qs, meta


def brier(p, y):
    return (np.asarray(p) - np.asarray(y)) ** 2


def boot(v, n=2000):
    v = np.asarray(v)
    idx = rng.integers(0, len(v), (n, len(v)))
    m = v[idx].mean(1)
    return v.mean(), np.percentile(m, 2.5), np.percentile(m, 97.5)


def main():
    keys, qs, meta = load()
    y = np.array([meta[k][1] for k in keys])
    src = [meta[k][0] for k in keys]
    market = np.array([s in ("manifold", "polymarket", "metaculus", "infer") for s in src])
    out = [f"# Validation empirique des méthodes d'agrégation et de calibration de NomosX\n",
           f"Données : {len(keys)} questions résolues de ForecastBench (2024-07-21), {sum(len(qs[k]) for k in keys)} prévisions "
           f"individuelles de superprévisionnistes ({int(market.sum())} questions de marché, {int((~market).sum())} questions de données). "
           f"Brier moyen, IC à 95 % par bootstrap.\n"]

    # E1 — aggregation of 3 members (NomosX runs 3 forecasters), 200 random draws of 3 per question
    R = 200
    rows = collections.defaultdict(list)
    for _ in range(R):
        pick = [np.array(rng.choice(qs[k], 3, replace=False)) for k in keys]
        conf = [rng.choice([50, 75, 95], 3) for _ in keys]              # self-reported, uninformative
        rows["Un seul prévisionniste"].append(brier([p[0] for p in pick], y))
        rows["Moyenne simple"].append(brier([p.mean() for p in pick], y))
        rows["Médiane"].append(brier([np.median(p) for p in pick], y))
        rows["Moyenne en logit"].append(brier([from_lo(to_lo(p).mean()) for p in pick], y))
        rows["Code NomosX actuel (poids de confiance, arrondi, bornes 5-95 %)"].append(
            brier([nomosx_pool(p, c) for p, c in zip(pick, conf)], y))
        rows["NomosX sans poids de confiance (poids égaux)"].append(
            brier([nomosx_pool(p, np.full(3, 50)) for p in pick], y))
        rows["NomosX avec bornes 2-98 % au lieu de 5-95 %"].append(
            brier([min(0.98, max(0.02, round(float(from_lo(to_lo(p).mean())) * 100) / 100)) for p in pick], y))
    out.append("## 1. Agréger 3 prévisionnistes (comme NomosX)\n")
    out.append("| Méthode | Brier, toutes questions | Brier, questions de marché | Brier, questions de données |\n|---|---|---|---|")
    for name, vals in rows.items():
        v = np.mean(vals, 0)
        a, m_, d_ = boot(v), boot(v[market]), boot(v[~market])
        out.append(f"| {name} | {a[0]:.4f} [{a[1]:.4f}–{a[2]:.4f}] | {m_[0]:.4f} | {d_[0]:.4f} |")

    # E2 — ensemble size
    out.append("\n## 2. Combien de prévisionnistes ? (moyenne en logit)\n")
    out.append("| Membres | Brier | Gain vs 1 |\n|---|---|---|")
    b1 = None
    for kk in (1, 2, 3, 4, 5, 7):
        vals = []
        for _ in range(R):
            vals.append(brier([from_lo(to_lo(np.array(rng.choice(qs[k], min(kk, len(qs[k])), replace=False))).mean()) for k in keys], y))
        v = np.mean(vals, 0); m = v.mean()
        b1 = b1 or m
        out.append(f"| {kk} | {m:.4f} | {100 * (1 - m / b1):.0f} % |")

    # E3 — extremizing and calibration, cross-validated by question (5 folds)
    folds = rng.integers(0, 5, len(keys))
    pool3 = np.array([from_lo(to_lo(np.array(rng.choice(qs[k], 3, replace=False))).mean()) for k in keys])
    res = collections.defaultdict(lambda: np.zeros(len(keys)))
    ds = []
    for f in range(5):
        tr, te = folds != f, folds == f
        res["Sans calibration (état actuel : Platt identité, jamais ajusté)"][te] = brier(pool3[te], y[te])
        # extremizing: choose d on train
        best = min((np.mean(brier(from_lo(d * to_lo(pool3[tr])), y[tr])), d) for d in np.arange(0.8, 2.01, 0.05))[1]
        ds.append(best)
        res["Extrémisation apprise (facteur d sur le pli d'entraînement)"][te] = brier(from_lo(best * to_lo(pool3[te])), y[te])
        ab = fit_platt(pool3[tr], y[tr])
        res["Platt global (code NomosX fitPlatt)"][te] = brier(apply_platt(pool3[te], ab), y[te])
        # hierarchical: global slope + per-source intercept (shrunk toward global)
        srcs = np.array(src)
        for s in set(srcs[te]):
            m_tr = tr & (srcs == s)
            if m_tr.sum() >= 30:
                abs_ = fit_platt(pool3[m_tr], y[m_tr])
                if abs_ is not None and ab is not None:
                    n = m_tr.sum(); lam = n / (n + 100)            # shrinkage toward the global fit
                    abh = (ab[0] * (1 - lam) + abs_[0] * lam, ab[1] * (1 - lam) + abs_[1] * lam)
                else:
                    abh = ab
            else:
                abh = ab
            m_te = te & (srcs == s)
            res["Platt hiérarchique par source (pente globale, ordonnée par source)"][m_te] = brier(apply_platt(pool3[m_te], abh), y[m_te])
    out.append("\n## 3. Calibration (validation croisée à 5 plis, ensemble de 3)\n")
    out.append("| Méthode | Brier [IC 95 %] |\n|---|---|")
    base = None
    for name, v in res.items():
        a = boot(v); base = base or a[0]
        out.append(f"| {name} | {a[0]:.4f} [{a[1]:.4f}–{a[2]:.4f}] ({100 * (1 - a[0] / base):+.1f} %) |")
    out.append(f"\nFacteur d'extrémisation appris par pli : {', '.join(f'{d:.2f}' for d in ds)}.")

    text = "\n".join(out) + "\n"
    open(os.path.join(HERE, "validate_forecast_methods.md"), "w").write(text)
    print(text)


if __name__ == "__main__":
    main()


# ── E4: forecaster lineup, member skill taken from the ForecastBench tournament leaderboard ─────────────
LB = {  # Brier Overall, tournament leaderboard (forecastbench-datasets/leaderboards/csv), superforecaster median = 0.103
    "glm-5": 0.136, "kimi-k3-max": 0.131, "deepseek-v4-pro": 0.157, "gemini-3.5-flash": 0.133,
    "gpt-5.5": 0.131, "gpt-5.5 + recherche web": 0.114, "gemini-3.8-flash + recherche web": 0.126,
    "claude-sonnet-5.5 + recherche web": 0.129,
}
SEARCH_GAIN = 0.114 / 0.131   # same model with / without live web search (gpt-5.5)


def lineup_section(keys, qs, y):
    ref = np.array([np.median(qs[k]) for k in keys])           # superforecaster median as the signal
    b_ref = np.mean(brier(ref, y))
    z = rng.standard_normal((400, len(keys)))                     # shared error across LLMs (same web, same priors)

    def member_sigma(target_ratio, rho):
        # noise sd so that one member reaches b_ref * target_ratio
        lo_, hi_ = 0.0, 4.0
        for _ in range(30):
            s = (lo_ + hi_) / 2
            e = np.sqrt(rho) * s * z[:50] + np.sqrt(1 - rho) * s * rng.standard_normal((50, len(keys)))
            b = np.mean(brier(from_lo(to_lo(ref) + e), y))
            lo_, hi_ = (s, hi_) if b < b_ref * target_ratio else (lo_, s)
        return s

    def ens(members, rho=0.5, trials=1):
        sig = [member_sigma(LB[m] / 0.103, rho) for m in members]
        out = []
        for r in range(200):
            shared = z[r]
            lo = []
            for s in sig:
                bias = np.sqrt(1 - rho) * s * rng.standard_normal(len(keys)) * np.sqrt(0.5)     # stable model view
                samp = [np.sqrt(1 - rho) * s * rng.standard_normal(len(keys)) * np.sqrt(0.5) for _ in range(trials)]
                lo.append(to_lo(ref) + np.sqrt(rho) * s * shared + bias + np.mean(samp, 0))
            p = np.clip(from_lo(np.mean(lo, 0)), 0.05, 0.95)
            out.append(np.mean(brier(p, y)))
        return np.mean(out) / b_ref * 0.103                        # back on the leaderboard scale

    rows = [
        ("Trio actuel : glm-5 + kimi-k3 + deepseek-v4-pro", ["glm-5", "kimi-k3-max", "deepseek-v4-pro"], 1),
        ("deepseek remplacé par gemini-3.5-flash", ["glm-5", "kimi-k3-max", "gemini-3.5-flash"], 1),
        ("+ 2 essais par prévisionniste", ["glm-5", "kimi-k3-max", "gemini-3.5-flash"], 2),
        ("Trio avec recherche web en ligne : kimi + gemini-3.8-flash + gpt-5.5", ["kimi-k3-max", "gemini-3.8-flash + recherche web", "gpt-5.5 + recherche web"], 1),
        ("idem + 2 essais", ["kimi-k3-max", "gemini-3.8-flash + recherche web", "gpt-5.5 + recherche web"], 2),
    ]
    txt = ["\n## 4. Composition du trio (Brier individuel réel du classement ForecastBench, corrélation des erreurs 0,5)\n",
           "Échelle du classement : médiane des superprévisionnistes = 0,103 ; meilleur système = 0,094.\n",
           "| Trio | Brier estimé |\n|---|---|"]
    for name, mem, tr in rows:
        txt.append(f"| {name} | {ens(mem, trials=tr):.3f} |")
    txt.append(f"\nSensibilité à la corrélation (trio actuel) : ρ=0,3 → {ens(rows[0][1], rho=0.3):.3f} ; ρ=0,7 → {ens(rows[0][1], rho=0.7):.3f}.")
    return "\n".join(txt) + "\n"


if __name__ == "__main__" and len(sys.argv) > 1:
    keys, qs, meta = load()
    y = np.array([meta[k][1] for k in keys])
    s = lineup_section(keys, qs, y)
    open(os.path.join(HERE, "validate_forecast_methods.md"), "a").write(s)
    print(s)
