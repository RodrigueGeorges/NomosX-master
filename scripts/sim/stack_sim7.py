"""
NomosX simulator v7 — ONE model for today's pipe and for every step of the correction plan.

Why v7: v5 (funnel, ~23 %) and v6 (build-until-valid, ~81 %) were two different models with different
baselines, so their numbers could not be compared. v7 models the real control flow audited on origin/main
(2026-11-30) and turns each plan item on/off in the same model.

Audited facts encoded here (origin/main 3753981):
  * dispatcher preflight exists but probes ACADEMIC providers only (OpenAlex/Crossref/S2/arXiv) -> weak signal
    of whether news / official / data exist for a breaking forecast question.
  * CYCLE_MAX_NEW_SUBJECTS = 3 counts dispatches: once 3 fresh subjects are dispatched, pre-validated spares are
    skipped even if the 3 were refused within minutes -> no topic swap inside a cycle today.
  * S39 thesis sufficiency refuses at pipeline-v2.ts:732, BEFORE the analyst and the arbiter's forecast rebind.
  * word cap 3500 checked only at publication-gate.ts:520; nothing bounds generation (canary 10: 8770 words).
  * repair tail reserve exists for wall-clock (REPAIR_TAIL_RESERVE_MS 30 min) but NOT for cost: the $ guard
    ($1.5 at canary time, $2.5 since #49) kills repairs (canary 10 binding repair).
  * opposite-family routing applies only to fact_check / citation_verification: analyst_brief, elenchus,
    critique, stress_test all run on Kimi K3.1 Pro (producer judges itself).
  * glm-5.3 (thinking in jsonMode, measured truncations) still serves editorial_arbiter, auto_revision,
    structural_editor, meta_analysis, strategic_analyst, harvard_council, primary_data_synthesis.
  * existing repairs: DA rewrite + re-judge, thesis-binding repair, revision -> regeneration ladder, gap fill,
    held-retry next cycle (20 h). No fixer for length or for missing recent sources.
  * replay tooling exists (lib/llm/cassette.ts, scripts/replay-run.ts, 4 cassettes) -> frozen set = extend it.

Calibration: likelihood-weighted sampling of the base parameters on every observed prod outcome
(run 11, run 12, runs 13-17, canaries 9-10). Fixer efficacies of components that do not exist yet cannot be
calibrated: they are drawn from explicit priors, so every plan result is reported with p10-p90.

Usage: python3 scripts/sim/stack_sim7.py [--draws 6000] [--post 400] [--cycles 200]
"""
import os, sys, json
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
arg = lambda k, d: int(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
DRAWS, POST, CYCLES = arg("--draws", 6000), arg("--post", 400), arg("--cycles", 200)

# ── base parameters (calibrated) ────────────────────────────────────────────────────────────────────────────
PRIOR = dict(
    q_well=(0.3, 0.75),     # share of dispatched forecast questions that are well posed
    news_old=(0.0, 0.25),   # P(≥3 recent news) before the news lane (#45/#46)
    news_lane=(0.2, 0.75),  # P(≥3 recent news) with the news lane when it works
    route_bad=(0.4, 0.95),  # P(off-domain flooding) on breaking topics, blind fan-out
    c_core=(0.4, 0.9),      # P(corpus core OK) baseline
    s39=(0.1, 0.6),         # P(S39 passes) baseline on breaking topics
    da0=(25.0, 50.0),       # DA score baseline
    q0=(55.0, 68.0),        # quality baseline
    fab=(0.3, 0.8),         # P(unsourced / invented number) baseline
    da_rep=(0.1, 0.5),      # success of today's DA rewrite
    eff=(0.3, 0.85),        # P(a merged-but-unverified fix actually works in prod)
    t_scout=(12.0, 30.0),   # minutes scout+rank+filters today
    t_tail=(55.0, 140.0),   # minutes analyst -> gate today (canary 9: 143 min total)
    w_med=(6000.0, 11000.0),  # median words of a rendered note without a generation cap
)
KEYS = list(PRIOR)

# ── fixer efficacies of components to build (not calibratable -> priors) ───────────────────────────────────
FIX_PRIOR = dict(
    f_search=(0.4, 0.9),    # targeted retrieval of one missing need (× answerability)
    f_comp=(0.8, 0.98),     # compress to the cap without touching thesis / numbers
    f_pin=(0.85, 0.99),     # align the written probability on the voted one (mostly deterministic)
    f_num=(0.7, 0.95),      # source-or-delete each number
    f_da=(0.3, 0.7),        # targeted repair of DA objections, judged by another family
    f_rev=(0.3, 0.6),       # rubric-guided revision (+quality)
    f_q=(0.4, 0.8),         # reformulate an ill-posed question against the probed evidence
)
FKEYS = list(FIX_PRIOR)

# ── plan items (ids used in the doc and the Devin prompt) ──────────────────────────────────────────────────
PLAN = [
    ("A", "Déblocage : longueur bornée à la génération (cible 3 000 mots), budgets par étape, journaux persistants", 1.0,
          ["gen_cap", "stage_budgets"]),
    ("0", "Fondations : une branche, jeu figé de 10 sujets (outillage cassette existant), PR #41-#49 et drapeaux prod vérifiés", 2.5,
          ["one_branch", "frozen_set", "verify_merged"]),
    ("1", "Collecte : orchestrateur de preuves typé (liste autorisée, contrat de composition, preflight re-ciblé), corroboration", 3.5,
          ["allowlist", "orchestrator", "composition", "typed_probe", "corroboration"]),
    ("2", "Question = contrat : bureau de la question, suffisance prévision à la place du refus S39", 1.5,
          ["question_desk", "forecast_suff"]),
    ("3", "Modèles : juge ≠ producteur, glm-5.3 retiré du JSON, juge final Sonnet", 1.0,
          ["judge_indep", "glm_json", "final_judge"]),
    ("4", "Boucle contrat → correcteur : table motif → correcteur, réserve $ et temps, remplacement de sujet, contrats à l'étape", 4.0,
          ["fixers", "reserve", "swap", "early_contracts"]),
]
ALL_ITEMS = [k for _, _, _, ks in PLAN for k in ks]
MERGED_UNVERIFIED = ["news_lane", "pin", "qv", "sanitizer", "contracts_gate"]   # on main, not proven in prod
META = {"one_branch", "frozen_set"}


STRESS = {"on": False}   # pessimistic structural variant (see main, section "Stress")


def cfg_of(items, merged=True):
    c = {k: 0 for k in ALL_ITEMS + MERGED_UNVERIFIED}
    if merged:
        for k in MERGED_UNVERIFIED:
            c[k] = 1
    for k in items:
        c[k] = 1
    return c


def sim_topics(par, fx, cfg, rng, n, kind="breaking", deadline=180.0, guard=2.5, a=None, well=None):
    """Vectorised per-topic pipeline. par/fx: dict of arrays (len n) or scalars."""
    g = lambda d, k: np.broadcast_to(np.asarray(d[k], float), (n,))
    u = lambda: rng.random(n)
    a = rng.beta(2, 2, n) if a is None else a
    well = (u() < g(par, "q_well")) if well is None else well
    boost = 0.35 * cfg["one_branch"] + 0.55 * cfg["frozen_set"]

    def L(k):
        if not cfg.get(k, 0):
            return np.zeros(n, bool)
        if k in MERGED_UNVERIFIED:
            e = np.where(cfg["verify_merged"], 0.95, g(par, "eff") + (1 - g(par, "eff")) * boost)
        else:
            e = 0.6 + 0.4 * boost            # new code, quality of delivery depends on frozen-set verification
            if STRESS["on"]:
                e = 0.5 + 0.3 * boost        # stress: a third of new components under-deliver even when verified
        return u() < e

    A = {k: L(k) for k in set(ALL_ITEMS + MERGED_UNVERIFIED) - META}
    brk = kind == "breaking"
    t = np.ones(n); cost = np.full(n, 0.02)
    reserve = A["reserve"]
    prod_guard = np.where(reserve, 0.7 * guard, guard)      # production may not touch the 30 % reserve
    fix_budget = np.where(reserve, 0.3 * guard, 0.0)

    def fixer(mask, p, tries, minutes, dollars):
        """Contract -> fixer: retry `tries` times on `mask` topics, each success w.p. p. Returns still-failing."""
        nonlocal t, cost, fix_budget
        fail = mask.copy()
        if STRESS["on"]:                     # stress: fixers 30 % weaker, one try, and fail together on hard topics
            p = 0.7 * p * (0.4 + 0.6 * a); tries = 1
        for _ in range(tries):
            can = fail & A["fixers"] & (fix_budget >= dollars) & (t + minutes <= deadline)
            ok = can & (u() < p)
            t = t + can * minutes; cost = cost + can * dollars; fix_budget = fix_budget - can * dollars
            fail = fail & ~ok
        return fail

    # S1 evidence ──────────────────────────────────────────────────────────────────────────────────────────
    p_news = np.where(A["news_lane"], g(par, "news_lane"), g(par, "news_old")) if brk else np.full(n, 0.3)
    p_news = np.where(A["orchestrator"], 0.55 + 0.4 * a, p_news * (0.5 + a))
    news = u() < np.clip(p_news, 0, 0.98)
    official = u() < np.where(A["orchestrator"], 0.5 + 0.45 * a, np.where(A["allowlist"], 0.35, 0.15))
    p_off = g(par, "route_bad") * (1.0 if brk else 0.3)
    p_off = np.where(A["allowlist"], 0.15, p_off); p_off = np.where(A["orchestrator"], 0.05, p_off)
    offdom = u() < p_off
    poisoned = (news & (u() < 0.04)) & ~(A["corroboration"] & (u() < 0.85))
    p_core = (g(par, "c_core") * np.where(offdom, 0.55, 1.0) * np.where(news, 1.15, 0.85)
              * np.where(official, 1.1, 1.0) * (0.7 + 0.6 * a)) if brk else np.full(n, 0.97)
    core_ok = u() < np.clip(p_core, 0, 0.98)
    t += np.where(A["stage_budgets"], 9.0, g(par, "t_scout")); cost += 0.15
    needs_ok = news & (official | (u() < 0.5))
    replan = A["orchestrator"] & ~needs_ok & (u() < 0.6 * (0.3 + 0.6 * a))
    news |= replan; needs_ok |= replan; core_ok |= replan & (u() < 0.7)
    contract = A["composition"] | A["orchestrator"]
    bad = ~(core_ok & (needs_ok | ~contract))
    still = fixer(bad, g(fx, "f_search") * (0.3 + 0.6 * a), 2, 4.0, 0.03)
    fixed = bad & ~still
    news |= fixed; needs_ok |= fixed; core_ok |= fixed
    corpus_ok = ~still
    t += np.where(~corpus_ok & ~contract, 4.0, 0.0)          # today the refusal comes after filters/reader

    # S2 thesis sufficiency ───────────────────────────────────────────────────────────────────────────────
    p39 = (g(par, "s39") * np.where(news, 1.8, 1.0) * np.where(offdom, 0.4, 1.0) * (0.6 + 0.8 * a)) if brk \
        else np.full(n, 0.95)
    s39_ok = u() < np.clip(p39, 0, 0.97)
    fc_ok = needs_ok & (u() < 0.9)
    thesis_ok = np.where(A["forecast_suff"], fc_ok | s39_ok, s39_ok)
    still = fixer(corpus_ok & ~thesis_ok & A["forecast_suff"], g(fx, "f_search") * (0.3 + 0.6 * a), 1, 4.0, 0.03)
    thesis_ok = thesis_ok | (corpus_ok & A["forecast_suff"] & ~still & ~thesis_ok)
    t += np.where(corpus_ok, 8.0, 0.0)                       # reader
    cost += np.where(corpus_ok, 0.1, 0.0)
    reached = corpus_ok & thesis_ok
    refusal_min = t.copy()

    # S3-S5 analyst, arbiter, render, DA ──────────────────────────────────────────────────────────────────
    tail = np.where(A["stage_budgets"], rng.normal(40, 8, n), g(par, "t_tail") + rng.normal(0, 8, n))
    tail -= np.where(A["early_contracts"], 6.0, 0.0)
    t += np.where(reached, tail, 0.0); cost += np.where(reached, np.where(A["stage_budgets"], 1.05, 1.3), 0.0)
    words = np.where(A["gen_cap"], rng.normal(3000, 250, n), g(par, "w_med") * np.exp(rng.normal(0, 0.25, n)))
    over_cap = words > 3500
    pinned = u() < np.where(A["pin"], 0.9, 0.12)            # #41 rebind + #47 pin
    trunc = u() < np.where(A["glm_json"], 0.02, 0.15)        # arbiter on glm-5.3 in jsonMode
    priced = pinned & ~trunc
    fresh = np.clip(np.where(news, 0.75, 0.3) + np.where(official, 0.1, 0) + rng.normal(0, 0.08, n), 0, 1)
    fab = u() < np.clip(g(par, "fab") * (1 - 0.4 * fresh) * np.where(offdom, 1.3, 1.0), 0, 1)
    fab &= ~(A["sanitizer"] & (u() < 0.85))
    detect = np.where(A["judge_indep"], 0.85, 0.55) + np.where(A["early_contracts"], 0.08, 0.0)
    fab_seen = fab & (u() < detect)
    if True:  # number fixer: an unsourced number that is seen gets sourced or deleted
        left = fixer(reached & fab_seen, g(fx, "f_num"), 1, 2.0, 0.02)
        fab = fab & ~(reached & fab_seen & ~left)
        fab_seen = fab_seen & fab
    fab |= poisoned
    s = (g(par, "da0") + 18 * (fresh - 0.3) + 10 * priced - 25 * fab_seen - 6 * np.minimum(words, 12000) / 10000
         - 8 * ~well + rng.normal(0, 9, n))
    s = np.clip(s, 0, 100)
    da_fail = (u() < 1 / (1 + np.exp((s - 22) / 5))) | (s < 20)
    true_q = (g(par, "q0") + 10 * (fresh - 0.3) + 7 * priced + 0.18 * (s - 35) - 6 * fab - 5 * ~well
              - 6 * offdom + 3 * (u() < 0.85) + rng.normal(0, 5, n))

    # S6 repairs: today's (bounded by $ guard and clock) vs contract→fixer with reserve ───────────────────
    def legacy(mask, p, minutes, dollars):
        nonlocal t, cost
        can = mask & ~A["fixers"] & (cost + dollars <= prod_guard) & (t + minutes <= deadline)
        ok = can & (u() < p)
        t = t + can * minutes; cost = cost + can * dollars
        return mask & ~ok

    r = reached
    da_fail = legacy(r & da_fail, g(par, "da_rep"), 12.0, 0.25)
    da_fail = fixer(da_fail, g(fx, "f_da"), 2, 8.0, 0.12)
    unpriced = legacy(r & ~priced, 0.5, 5.0, 0.15)
    unpriced = fixer(unpriced, g(fx, "f_pin"), 1, 2.0, 0.03)
    priced = priced | (r & ~unpriced)            # a repaired contradiction is a priced forecast
    over = fixer(r & over_cap, g(fx, "f_comp"), 1, 3.0, 0.03)      # no legacy fixer for length
    recent_low = r & ~news & A["contracts_gate"]
    recent_low = fixer(recent_low, g(fx, "f_search") * (0.3 + 0.6 * a), 1, 4.0, 0.03)
    judged = true_q + rng.normal(0, 4, n)
    qlow = r & (judged < 72)
    for _ in range(2):   # rubric revision (+3) under fixers; today revision→regen ladder bounded by guard/clock
        before = qlow.copy()
        qlow = legacy(qlow, 0.25, 30.0, 0.5)
        qlow = fixer(qlow, g(fx, "f_rev"), 1, 6.0, 0.08)
        bump = before & ~qlow
        true_q = true_q + 4 * bump; judged = judged + 4 * bump
    hidden = fab | ~well | offdom
    fj = A["final_judge"] & hidden & (u() < 0.6)
    gate_contract = A["contracts_gate"] & ((fab & (u() < 0.5)) | (~well & (u() < 0.5)))
    timeout = r & (t > deadline)
    publish = r & ~timeout & ~da_fail & ~unpriced & ~over & ~recent_low & ~qlow & ~fj & ~gate_contract
    good = publish & well & ~fab & priced & ~offdom & (true_q >= 65)

    cat = np.full(n, "pub", dtype=object)
    cat[~corpus_ok] = "corpus"; cat[corpus_ok & ~thesis_ok] = "s39"
    cat[r & timeout] = "timeout"; cat[r & ~timeout & ~publish] = "held"
    reason = np.full(n, "", dtype=object)
    for m, lab in [(r & ~timeout & qlow, "qualité < barre"), (r & ~timeout & recent_low, "actualité récente < 3"),
                   (r & ~timeout & (fj | gate_contract), "défaut caché bloqué"), (r & ~timeout & da_fail, "contre-analyse"),
                   (r & ~timeout & unpriced, "prévision non chiffrée/contradictoire"), (r & ~timeout & over, "longueur > 3 500")]:
        reason[m & ~publish] = lab
    return dict(cat=cat, reason=reason, publish=publish, good=good, faulty=publish & ~good, reached=r,
                news=news, minutes=t, refusal_min=refusal_min, cost=cost, words=words, quality=true_q, a=a, well=well)


# ── observed prod batches (config as deployed then) ────────────────────────────────────────────────────────
NONE = cfg_of([], merged=False)
BATCHES = [
    # name, kind, cfg, deadline, guard, observed outcome counts, extra observations
    ("run 11 (6 académiques)", "academic", NONE, 1e9, 1e9, dict(corpus=0, s39=0, timeout=0, held=6, pub=0), dict(q=(64.2, 3.0))),
    ("run 12 (4 breaking)", "breaking", NONE, 1e9, 1e9, dict(corpus=2, s39=0, timeout=0, held=2, pub=0), dict(q=(57.0, 4.0))),
    ("runs 13-17 (5 breaking)", "breaking", dict(NONE, qv=1, contracts_gate=1), 1e9, 1e9,
     dict(corpus=3, s39=2, timeout=0, held=0, pub=0), dict(news=(0, 5), ref=(13, 28))),
    ("canaries 9-10 (3)", "breaking", dict(NONE, qv=1, contracts_gate=1, pin=1, news_lane=1, sanitizer=1), 143.0, 1.5,
     dict(corpus=0, s39=1, timeout=1, held=1, pub=0), dict(words=8770)),
]
CATS = ["corpus", "s39", "timeout", "held", "pub"]


def draw_prior(rng, m, prior):
    return {k: lo + (hi - lo) * rng.random(m) for k, (lo, hi) in prior.items()}


def loglik(par_row, rng, n=300, batches=BATCHES):
    ll = 0.0; preds = []
    fx = {k: (lo + hi) / 2 for k, (lo, hi) in FIX_PRIOR.items()}
    for name, kind, cfg, dl, gd, obs, extra in batches:
        r = sim_topics(par_row, fx, cfg, rng, n, kind, dl, gd)
        p = np.array([(r["cat"] == c).mean() for c in CATS]); p = (p + 0.5 / n) / (1 + 2.5 / n)
        k = np.array([obs[c] for c in CATS])
        ll += float((k * np.log(p)).sum()); preds.append(p)
        if "q" in extra and r["reached"].any():
            mu = r["quality"][r["reached"]].mean(); ll += -0.5 * ((mu - extra["q"][0]) / extra["q"][1]) ** 2
        if "news" in extra:
            pn = np.clip(r["news"].mean(), 1e-3, 1 - 1e-3); ll += extra["news"][1] * np.log(1 - pn)
        if "ref" in extra:
            m = r["cat"] == "corpus"
            if m.any():
                mu = r["refusal_min"][m].mean(); ll += -0.5 * ((mu - 20.5) / 4.0) ** 2
        if "words" in extra:
            ll += -0.5 * ((np.log(extra["words"]) - np.log(par_row["w_med"])) / 0.25) ** 2
    return ll, preds


def calibrate(rng, batches=BATCHES, draws=DRAWS):
    th = draw_prior(rng, draws, PRIOR)
    lls = np.empty(draws)
    for i in range(draws):
        lls[i], _ = loglik({k: th[k][i] for k in KEYS}, rng, batches=batches)
    w = np.exp(lls - lls.max()); w /= w.sum()
    ess = 1 / (w ** 2).sum()
    idx = rng.choice(draws, POST, p=w)
    return {k: th[k][idx] for k in KEYS}, ess


def cycle(post, cfg, rng, cycles=CYCLES, k_cand=15, deadline=180.0, guard=2.5):
    """One cycle = radar 15 candidates -> question gate -> preflight -> dispatch. Returns per-posterior-draw stats."""
    P = len(post["q_well"]); n_slots = 6
    fxs = draw_prior(rng, P, FIX_PRIOR)
    res = []
    for j in range(P):
        par = {k: post[k][j] for k in KEYS}; fx = {k: fxs[k][j] for k in FKEYS}
        N = cycles
        a = rng.beta(2, 2, (N, k_cand))
        well = rng.random((N, k_cand)) < par["q_well"]
        if cfg["qv"]:   # verifier: an ill-posed question is caught and reformulated (else dropped)
            e = 0.95 if cfg["verify_merged"] else par["eff"]
            caught = ~well & (rng.random(well.shape) < 0.7 * e)
            refo = caught & (rng.random(well.shape) < 0.45)
            well = well | refo
            drop = caught & ~refo
        else:
            drop = np.zeros_like(well)
        if cfg["question_desk"]:   # contract on the question: other-family check + reformulation, else drop (swap refills)
            eq = 0.6 + 0.4 * (0.35 * cfg["one_branch"] + 0.55 * cfg["frozen_set"])
            caught2 = ~well & (rng.random(well.shape) < 0.9 * eq)
            fq = fx["f_q"] * (0.7 * (0.4 + 0.6 * a) if STRESS["on"] else 1.0)
            caught2 = caught2 & (rng.random(well.shape) < (0.75 if STRESS["on"] else 1.0))
            refo2 = caught2 & (rng.random(well.shape) < fq)
            well = well | refo2
            drop = drop | (caught2 & ~refo2)
        if cfg["typed_probe"]:
            score = a + rng.normal(0, 0.12, a.shape)
        else:            # academic-only preflight: weakly related to news/official availability
            score = 0.3 * a + rng.normal(0, 0.25, a.shape)
        score = np.where(drop, -9, score)
        order = np.argsort(-score, axis=1)[:, :n_slots]
        rows = np.arange(N)[:, None]
        A_ = a[rows, order].ravel(); W_ = well[rows, order].ravel()
        r = sim_topics(par, fx, cfg, rng, N * n_slots, "breaking", deadline, guard, a=A_, well=W_)
        shape = lambda x: x.reshape(N, n_slots)
        reached, good, pub = shape(r["reached"]), shape(r["good"]), shape(r["publish"])
        cost, mins = shape(r["cost"]), shape(r["minutes"])
        if cfg["swap"]:  # dispatch until 3 subjects reached the analyst (early refusals do not count), max 6
            cum_reach = np.cumsum(reached, axis=1)
            disp = np.concatenate([np.ones((N, 1), bool), cum_reach[:, :-1] < 3], axis=1)
        else:            # today: CYCLE_MAX_NEW_SUBJECTS=3 counts dispatches -> first 3 only
            disp = np.zeros((N, n_slots), bool); disp[:, :3] = True
        g_c = (good & disp).sum(1); p_c = (pub & disp).sum(1)
        res.append(dict(c1=(g_c >= 1).mean(), goods=g_c.mean(),
                        faulty=((pub & ~good & disp).sum() / max((pub & disp).sum(), 1)),
                        cost_good=((cost * disp).sum() / (good & disp).sum()) if (good & disp).sum() else np.nan,
                        p90min=np.percentile(mins[disp & reached], 90) if (disp & reached).any() else np.nan,
                        disp=disp.sum(1).mean(), reached=(reached & disp).sum(1).mean(),
                        good_per_reached=(good & disp).sum() / max((reached & disp).sum(), 1),
                        cat={c: float((shape(r["cat"] == c) & disp).sum() / disp.sum()) for c in CATS},
                        reason={lab: float((shape(r["reason"] == lab) & disp).sum() / disp.sum())
                                for lab in set(r["reason"]) - {""}},
                        fx=fx, par=par))
    return res


def summ(res, key):
    v = np.array([x[key] for x in res], float); v = v[np.isfinite(v)]
    return np.median(v), np.percentile(v, 10), np.percentile(v, 90)


def fmt(res, key, pct=True, d=1):
    v = np.array([x[key] for x in res], float)
    if np.isfinite(v).mean() < 0.5:
        return "— (trop peu de bonnes notes)"
    m, lo, hi = summ(res, key)
    if pct:
        return f"{m:.0%} [{lo:.0%}–{hi:.0%}]"
    return f"{m:.{d}f} [{lo:.{d}f}–{hi:.{d}f}]"


def main():
    rng = np.random.default_rng(2026)
    out = ["# Simulateur v7 — un seul modèle pour l'état actuel et chaque étape du plan\n"]

    # 1. calibration + posterior predictive + hold-out ────────────────────────────────────────────────────
    post, ess = calibrate(rng)
    out.append(f"Calibration : {DRAWS:,} tirages pondérés par la vraisemblance des 18 sujets observés, "
               f"taille d'échantillon effective {ess:.0f}, {POST} tirages a posteriori.\n")
    out.append("Posterior (médiane [p10–p90]) : " + ", ".join(
        f"{k} {np.median(post[k]):.2f} [{np.percentile(post[k], 10):.2f}–{np.percentile(post[k], 90):.2f}]" for k in KEYS) + "\n")
    out.append("## Contrôle prédictif (le modèle reproduit-il ce qu'on a observé ?)\n")
    out.append("| Lot | Observé (corpus/S39/délai/HELD/publié) | Prédit, sur 400 tirages a posteriori |\n|---|---|---|")
    preds = np.zeros((len(BATCHES), len(CATS)))
    for j in range(POST):
        _, p = loglik({k: post[k][j] for k in KEYS}, rng, n=200)
        preds += np.array(p)
    preds /= POST
    for (name, _, _, _, _, obs, _), p in zip(BATCHES, preds):
        tot = sum(obs.values())
        out.append(f"| {name} | {'/'.join(str(obs[c]) for c in CATS)} | "
                   + "/".join(f"{x * tot:.1f}" for x in p) + " |")
    # hold-out: calibrate without the canaries, predict them
    post_h, _ = calibrate(rng, BATCHES[:3], draws=DRAWS // 2)
    ph = np.zeros(len(CATS))
    for j in range(POST):
        _, p = loglik({k: post_h[k][j] for k in KEYS}, rng, n=200, batches=BATCHES[3:])
        ph += p[0]
    ph /= POST
    out.append(f"\nHors échantillon : calibré sans les canaries, le modèle prédit pour les 3 sujets canaries "
               + ", ".join(f"{c} {x * 3:.1f}" for c, x in zip(CATS, ph)) + " (observé : corpus 0, S39 1, délai 1, HELD 1, publié 0).\n")

    # 2. cumulative plan ──────────────────────────────────────────────────────────────────────────────────
    out.append("## Plan cumulé (un cycle = 15 candidats radar ; médiane [p10–p90] sur l'incertitude des paramètres)\n")
    hdr = ("| Étape | ≥1 bonne note par cycle | Bonnes notes par cycle | Bonnes / sujet ayant atteint l'analyste | "
           "Fautives parmi publiées | $ par bonne note | Sujets lancés / cycle | p90 min / sujet |\n|---|---|---|---|---|---|---|---|")
    out.append(hdr)
    results = {}
    steps = [("Aujourd'hui (main, PR fusionnées non vérifiées)", [])]
    acc = []
    for pid, label, days, items in PLAN:
        acc = acc + items
        steps.append((f"+ {pid}. {label.split(' :')[0]}", list(acc)))
    for name, items in steps:
        res = cycle(post, cfg_of(items), rng)
        results[name] = res
        out.append(f"| {name} | {fmt(res, 'c1')} | {fmt(res, 'goods', False)} | {fmt(res, 'good_per_reached')} | "
                   f"{fmt(res, 'faulty')} | {fmt(res, 'cost_good', False)} | {fmt(res, 'disp', False)} | {fmt(res, 'p90min', False, 0)} |")
    full = steps[-1][1]; res_full = results[steps[-1][0]]

    # 3. leave-one-out on the full plan ──────────────────────────────────────────────────────────────────
    out.append("\n## Ce que coûte le retrait de chaque élément (plan complet moins un)\n")
    out.append("| Élément retiré | ≥1 bonne note par cycle | Bonnes notes par cycle | Fautives |\n|---|---|---|---|")
    base_g = summ(res_full, "goods")[0]
    loo = []
    for k in [x for x in full if x not in ("allowlist", "composition")]:
        res = cycle(post, cfg_of([x for x in full if x != k]), rng, cycles=max(60, CYCLES // 3))
        loo.append((summ(res, "goods")[0] - base_g, k, res))
    for d, k, res in sorted(loo):
        out.append(f"| {k} | {fmt(res, 'c1')} | {fmt(res, 'goods', False)} ({d:+.2f}) | {fmt(res, 'faulty')} |")

    # 3b. greedy phase ordering by good notes gained per dev-day
    out.append("\n## Ordre des phases qui rapporte le plus tôt (glouton : bonnes notes par cycle gagnées par jour de dev)\n")
    left = list(PLAN); done = []; cur = 0.0; order = []
    while left:
        best = None
        for ph in left:
            res = cycle(post, cfg_of(done + ph[3]), rng, cycles=max(60, CYCLES // 3))
            gain = (summ(res, "goods")[0] - cur) / ph[2]
            if best is None or gain > best[0]:
                best = (gain, ph, res)
        gain, ph, res = best
        done += ph[3]; cur = summ(res, "goods")[0]; left.remove(ph)
        order.append(f"{ph[0]} ({ph[2]:g} j) → {fmt(res, 'c1')} de cycles avec ≥1 bonne note, {cur:.1f} bonnes/cycle")
    out += [f"{i + 1}. {o}" for i, o in enumerate(order)]

    # 4. where the full plan still loses ─────────────────────────────────────────────────────────────────
    cats = {c: np.median([x["cat"][c] for x in res_full]) for c in CATS}
    reasons = {}
    for x in res_full:
        for lab, v in x["reason"].items():
            reasons.setdefault(lab, []).append(v)
    out.append("\n## Où le plan complet perd encore des sujets (part des sujets lancés)\n")
    out.append(", ".join(f"{c} {v:.0%}" for c, v in cats.items()) + ".  HELD par motif : "
               + ", ".join(f"{lab} {np.median(v):.1%}" for lab, v in sorted(reasons.items(), key=lambda z: -np.median(z[1]))))

    # 5. sensitivity of the full plan ────────────────────────────────────────────────────────────────────
    out.append("\n## Sensibilité (corrélation de rang avec ≥1 bonne note par cycle, plan complet)\n")
    c1 = np.array([x["c1"] for x in res_full])
    rk = lambda v: np.argsort(np.argsort(v))
    sens = []
    for k in KEYS:
        sens.append((np.corrcoef(rk(np.array([x["par"][k] for x in res_full])), rk(c1))[0, 1], k))
    for k in FKEYS:
        sens.append((np.corrcoef(rk(np.array([x["fx"][k] for x in res_full])), rk(c1))[0, 1], k))
    out.append(", ".join(f"{k} {r:+.2f}" for r, k in sorted(sens, key=lambda z: -abs(z[0]))[:8]))

    # 5b. stress test ───────────────────────────────────────────────────────────────────────────────────
    out.append("\n## Stress : hypothèses pessimistes (composants neufs à 50-80 % d'efficacité, correcteurs 30 % plus faibles, "
               "un seul essai, échecs corrélés sur les sujets difficiles, bureau de la question qui rate 25 % des questions mal posées)\n")
    out.append("| Étape | ≥1 bonne note par cycle | Bonnes notes par cycle | Fautives |\n|---|---|---|---|")
    STRESS["on"] = True
    acc = []
    for pid, label, days, items in [("Aujourd'hui", "", 0, [])] + PLAN:
        acc = acc + items
        res = cycle(post, cfg_of(acc), rng, cycles=max(60, CYCLES // 2))
        out.append(f"| {pid} | {fmt(res, 'c1')} | {fmt(res, 'goods', False)} | {fmt(res, 'faulty')} |")
    stress_full = res
    STRESS["on"] = False

    # 6. confidence statement ───────────────────────────────────────────────────────────────────────────
    out.append("\n## Niveau de confiance\n")
    for thr in (0.8, 0.9, 0.95):
        out.append(f"P(≥1 bonne note dans au moins {thr:.0%} des cycles) = {(c1 >= thr).mean():.0%} des tirages.")
    c1s = np.array([x["c1"] for x in stress_full])
    out.append(f"Sous stress : P(≥1 bonne note dans au moins 80 % des cycles) = {(c1s >= 0.8).mean():.0%} des tirages, "
               f"au moins 90 % = {(c1s >= 0.9).mean():.0%}.")
    weak = [x["c1"] for x in res_full if x["fx"]["f_search"] < 0.55 and x["fx"]["f_da"] < 0.45 and x["fx"]["f_q"] < 0.55]
    if weak:
        out.append(f"Si recherche ciblée, réparation des objections et reformulation de question sont toutes dans le bas de leur fourchette : "
                   f"médiane {np.median(weak):.0%} de cycles avec ≥1 bonne note.")

    text = "\n".join(out) + "\n"
    open(os.path.join(HERE, "stack_sim7_results.md"), "w").write(text)
    json.dump({name: {k: list(summ(res, k)) for k in ["c1", "goods", "good_per_reached", "faulty", "cost_good", "disp"]}
               for name, res in results.items()}, open(os.path.join(HERE, "stack_sim7_results.json"), "w"), indent=1)
    print(text)


if __name__ == "__main__":
    main()
