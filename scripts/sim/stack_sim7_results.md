# Simulateur v7 — un seul modèle pour l'état actuel et chaque étape du plan

Calibration : 6,000 tirages pondérés par la vraisemblance des 18 sujets observés, taille d'échantillon effective 179, 400 tirages a posteriori.

Posterior (médiane [p10–p90]) : q_well 0.56 [0.35–0.72], news_old 0.07 [0.01–0.19], news_lane 0.53 [0.29–0.70], route_bad 0.56 [0.44–0.81], c_core 0.71 [0.57–0.86], s39 0.51 [0.34–0.59], da0 38.36 [27.62–47.49], q0 63.44 [59.91–66.19], fab 0.52 [0.35–0.73], da_rep 0.33 [0.14–0.47], eff 0.61 [0.37–0.81], t_scout 17.06 [13.07–20.34], t_tail 115.26 [99.97–124.43], w_med 8644.59 [6901.84–10484.97]

## Contrôle prédictif (le modèle reproduit-il ce qu'on a observé ?)

| Lot | Observé (corpus/S39/délai/HELD/publié) | Prédit, sur 400 tirages a posteriori |
|---|---|---|
| run 11 (6 académiques) | 0/0/0/6/0 | 0.2/0.3/0.0/5.5/0.0 |
| run 12 (4 breaking) | 2/0/0/2/0 | 2.1/1.1/0.0/0.7/0.0 |
| runs 13-17 (5 breaking) | 3/2/0/0/0 | 2.7/1.4/0.0/0.9/0.0 |
| canaries 9-10 (3) | 0/1/1/1/0 | 1.5/0.8/0.3/0.4/0.0 |

Hors échantillon : calibré sans les canaries, le modèle prédit pour les 3 sujets canaries corpus 1.6, s39 0.9, timeout 0.2, held 0.4, pub 0.0 (observé : corpus 0, S39 1, délai 1, HELD 1, publié 0).

## Plan cumulé (un cycle = 15 candidats radar ; médiane [p10–p90] sur l'incertitude des paramètres)

| Étape | ≥1 bonne note par cycle | Bonnes notes par cycle | Bonnes / sujet ayant atteint l'analyste | Fautives parmi publiées | $ par bonne note | Sujets lancés / cycle | p90 min / sujet |
|---|---|---|---|---|---|---|---|
| Aujourd'hui (main, PR fusionnées non vérifiées) | 0% [0%–0%] | 0.0 [0.0–0.0] | 0% [0%–0%] | 0% [0%–0%] | — (trop peu de bonnes notes) | 3.0 [3.0–3.0] | 175 [170–177] |
| + A. Déblocage | 7% [2%–15%] | 0.1 [0.0–0.2] | 10% [4%–16%] | 47% [28%–70%] | 26.5 [14.9–70.3] | 3.0 [3.0–3.0] | 168 [157–172] |
| + 0. Fondations | 22% [8%–37%] | 0.2 [0.1–0.4] | 27% [14%–38%] | 34% [21%–57%] | 8.4 [5.4–19.0] | 3.0 [3.0–3.0] | 126 [122–129] |
| + 1. Collecte | 78% [62%–85%] | 1.2 [0.8–1.4] | 55% [47%–61%] | 13% [8%–19%] | 3.0 [2.7–3.8] | 3.0 [3.0–3.0] | 123 [117–127] |
| + 2. Question = contrat | 88% [80%–92%] | 1.5 [1.3–1.6] | 65% [59%–69%] | 7% [5%–9%] | 2.5 [2.3–2.9] | 3.0 [3.0–3.0] | 122 [114–126] |
| + 3. Modèles | 90% [84%–94%] | 1.6 [1.4–1.8] | 70% [65%–74%] | 3% [2%–4%] | 2.2 [2.0–2.5] | 3.0 [3.0–3.0] | 119 [105–124] |
| + 4. Boucle contrat → correcteur | 100% [98%–100%] | 2.5 [2.3–2.6] | 83% [78%–87%] | 3% [2%–4%] | 1.7 [1.6–1.8] | 3.3 [3.2–3.5] | 71 [68–74] |

## Ce que coûte le retrait de chaque élément (plan complet moins un)

| Élément retiré | ≥1 bonne note par cycle | Bonnes notes par cycle | Fautives |
|---|---|---|---|
| reserve | 94% [88%–98%] | 1.8 [1.6–2.0] (-0.66) | 2% [1%–4%] |
| frozen_set | 94% [89%–98%] | 1.9 [1.7–2.0] (-0.63) | 6% [4%–9%] |
| fixers | 95% [89%–98%] | 1.9 [1.7–2.1] (-0.56) | 2% [1%–4%] |
| question_desk | 97% [92%–100%] | 2.1 [1.8–2.3] (-0.42) | 7% [4%–11%] |
| gen_cap | 98% [94%–100%] | 2.1 [1.9–2.3] (-0.39) | 3% [1%–5%] |
| one_branch | 97% [94%–100%] | 2.1 [1.9–2.3] (-0.39) | 5% [3%–8%] |
| orchestrator | 97% [94%–100%] | 2.1 [2.0–2.3] (-0.36) | 8% [5%–11%] |
| swap | 98% [95%–100%] | 2.3 [2.1–2.4] (-0.22) | 3% [1%–5%] |
| glm_json | 100% [97%–100%] | 2.4 [2.2–2.6] (-0.09) | 3% [1%–6%] |
| corroboration | 100% [98%–100%] | 2.4 [2.3–2.6] (-0.07) | 4% [2%–6%] |
| judge_indep | 100% [98%–100%] | 2.5 [2.3–2.6] (-0.04) | 3% [2%–5%] |
| verify_merged | 100% [98%–100%] | 2.5 [2.3–2.6] (-0.04) | 3% [2%–6%] |
| early_contracts | 100% [98%–100%] | 2.5 [2.3–2.6] (-0.03) | 3% [2%–5%] |
| typed_probe | 100% [98%–100%] | 2.5 [2.3–2.6] (-0.01) | 3% [2%–5%] |
| final_judge | 100% [98%–100%] | 2.5 [2.3–2.6] (+0.00) | 7% [4%–10%] |
| stage_budgets | 100% [98%–100%] | 2.5 [2.3–2.6] (+0.00) | 3% [2%–5%] |
| forecast_suff | 100% [97%–100%] | 2.5 [2.3–2.7] (+0.02) | 2% [1%–4%] |

## Ordre des phases qui rapporte le plus tôt (glouton : bonnes notes par cycle gagnées par jour de dev)

1. A (1 j) → 6% [2%–15%] de cycles avec ≥1 bonne note, 0.1 bonnes/cycle
2. 1 (3.5 j) → 29% [15%–44%] de cycles avec ≥1 bonne note, 0.3 bonnes/cycle
3. 0 (2.5 j) → 77% [62%–86%] de cycles avec ≥1 bonne note, 1.2 bonnes/cycle
4. 2 (1.5 j) → 88% [80%–92%] de cycles avec ≥1 bonne note, 1.5 bonnes/cycle
5. 4 (4 j) → 100% [97%–100%] de cycles avec ≥1 bonne note, 2.4 bonnes/cycle
6. 3 (1 j) → 100% [98%–100%] de cycles avec ≥1 bonne note, 2.5 bonnes/cycle

## Où le plan complet perd encore des sujets (part des sujets lancés)

corpus 8%, s39 1%, timeout 0%, held 13%, pub 78%.  HELD par motif : défaut caché bloqué 5.7%, qualité < barre 3.5%, prévision non chiffrée/contradictoire 1.7%, longueur > 3 500 0.9%, contre-analyse 0.5%, actualité récente < 3 0.0%

## Sensibilité (corrélation de rang avec ≥1 bonne note par cycle, plan complet)

q0 +0.31, s39 +0.16, f_rev +0.15, da0 +0.11, fab +0.10, q_well +0.08, t_scout +0.08, w_med +0.08

## Stress : hypothèses pessimistes (composants neufs à 50-80 % d'efficacité, correcteurs 30 % plus faibles, un seul essai, échecs corrélés sur les sujets difficiles, bureau de la question qui rate 25 % des questions mal posées)

| Étape | ≥1 bonne note par cycle | Bonnes notes par cycle | Fautives |
|---|---|---|---|
| Aujourd'hui | 0% [0%–0%] | 0.0 [0.0–0.0] | 0% [0%–0%] |
| A | 5% [1%–12%] | 0.1 [0.0–0.1] | 47% [23%–75%] |
| 0 | 17% [6%–30%] | 0.2 [0.1–0.3] | 33% [18%–59%] |
| 1 | 61% [46%–72%] | 0.8 [0.6–1.0] | 13% [8%–20%] |
| 2 | 69% [58%–76%] | 1.0 [0.8–1.1] | 9% [6%–14%] |
| 3 | 72% [61%–79%] | 1.0 [0.8–1.2] | 5% [2%–8%] |
| 4 | 90% [84%–94%] | 1.6 [1.4–1.8] | 5% [3%–8%] |

## Niveau de confiance

P(≥1 bonne note dans au moins 80% des cycles) = 100% des tirages.
P(≥1 bonne note dans au moins 90% des cycles) = 100% des tirages.
P(≥1 bonne note dans au moins 95% des cycles) = 100% des tirages.
Sous stress : P(≥1 bonne note dans au moins 80 % des cycles) = 98% des tirages, au moins 90 % = 55%.
Si recherche ciblée, réparation des objections et reformulation de question sont toutes dans le bas de leur fourchette : médiane 100% de cycles avec ≥1 bonne note.
