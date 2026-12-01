# Simulateur v5.1 — pipe complet, calibré sur la prod (runs 11, 12, 13-17) + canaries 9-10

Calibration ABC : 40,000 tirages, 293 retenus. Évaluation : 6,000 sujets simulés par configuration.

Posterior (médiane [p10–p90]) : q_well 0.47 [0.29–0.58], news_base 0.05 [0.01–0.14], route_bad 0.65 [0.45–0.86], c_core 0.69 [0.50–0.86], s39_base 0.35 [0.17–0.54], da_base 45.65 [37.30–49.13], q_base 65.94 [62.13–67.52], fab 0.49 [0.33–0.72], eff_base 0.57 [0.36–0.76]

## Actuel (main, correctifs non vérifiés) vs plan complet

| Config | Atteint l'analyste | Publiées | Bonnes | Part fautive | ≥1 bonne/cycle de 3 | Bonnes/semaine (1 cycle/j) | min/sujet | $/sujet | $/bonne note |
|---|---|---|---|---|---|---|---|---|---|
| Actuel (main) | 13% | 1% | 0% | 61% | 1% | 0.1 | 32 | 0.28 | 99.6 |
| Plan complet | 57% | 25% | 23% | 9% | 54% | 4.8 | 32 | 0.82 | 3.6 |

## Où meurent les sujets

| Étape | Actuel | Plan complet |
|---|---|---|
| S0 question | 12% | 20% |
| S1 corpus/routage | 46% | 20% |
| S2 suffisance thèse | 28% | 4% |
| S4 délai dépassé | 4% | 2% |
| S3 prévision non chiffrée | 5% | 11% |
| S5 contre-analyse | 0% | 1% |
| S6 barrière | 3% | 17% |
| published | 1% | 25% |

## Feuille de route (ordre glouton : bonnes notes gagnées par jour de dev, part fautive ≤ 10 %)

| # | Levier | Jours (cumul) | Atteint l'analyste | Bonnes | Fautives | Bonnes/semaine | min/sujet |
|---|---|---|---|---|---|---|---|
| 1 | Producteur ≠ juge : DA/critique sur DeepSeek (reprendre #29) | 0.5 (0.5) | 13% | 1% | 22% | 0.1 | 32 |
| 2 | Liste autorisée domaine → fournisseurs (plus de biomédical/ML hors domaine, secours borné) | 1.0 (1.5) | 19% | 1% | 33% | 0.2 | 38 |
| 3 | Jeu figé de 10 sujets rejoué à chaque PR avant canary | 1.0 (2.5) | 24% | 1% | 31% | 0.2 | 41 |
| 4 | Une seule branche (main), portage des correctifs perdus d'integration | 0.5 (3.0) | 27% | 1% | 10% | 0.2 | 44 |
| 5 | Plafond 3 500 mots imposé À LA GÉNÉRATION (la barrière l'exige déjà : canary 10 = 8 770 mots) | 0.5 (3.5) | 26% | 6% | 12% | 1.3 | 40 |
| 6 | Juge final Sonnet 5.5 à la barrière | 0.5 (4.0) | 26% | 6% | 7% | 1.4 | 40 |
| 7 | Budgets de temps classement/lecture, synthèse protégée | 0.5 (4.5) | 27% | 10% | 9% | 2.0 | 21 |
| 8 | GLM-5.3 en JSON : budget de raisonnement ou bascule (6 tâches) | 0.5 (5.0) | 27% | 10% | 9% | 2.2 | 21 |
| 9 | S39 remplacé par un contrat de suffisance prévision | 1.0 (6.0) | 34% | 12% | 10% | 2.6 | 24 |
| 10 | Orchestrateur de preuves : besoins typés, fiches fournisseurs, sondage-vérification, web sur manque | 3.0 (9.0) | 58% | 24% | 8% | 5.1 | 33 |
| 11 | Anti-empoisonnement : ≥2 sources indépendantes pour un fait web clé | 0.5 (9.5) | 58% | 24% | 8% | 5.1 | 33 |
| 12 | Contrat de composition après scout : refus < 5 min avec motif | 0.5 (10.0) | 56% | 24% | 7% | 5.0 | 32 |

## Si on retire un levier du plan complet

| Levier retiré | Bonnes | Écart | Fautives |
|---|---|---|---|
| forecast_pin | 3% | -20% | 12% |
| brief_cap | 4% | -19% | 8% |
| evidence_orchestrator | 8% | -15% | 14% |
| frozen_replay | 10% | -13% | 21% |
| branch_consolidation | 12% | -11% | 18% |
| number_sanitizer | 15% | -8% | 17% |
| s39_forecast | 15% | -8% | 7% |
| time_bounds | 17% | -6% | 10% |
| question_verifier | 18% | -5% | 21% |
| glm_json_fix | 22% | -1% | 8% |
| news_lane | 22% | -0% | 8% |
| routing_allowlist | 23% | -0% | 9% |
| corroboration | 23% | +0% | 9% |
| final_judge | 23% | +0% | 17% |
| judge_independence | 24% | +1% | 9% |
| composition_contract | 24% | +1% | 10% |
| stage_contracts | 25% | +2% | 15% |

## Robustesse (300 tirages : efficacité de base de chaque levier tirée dans [0,2 ; 0,8] avant consolidation et rejeu figé)

Plan complet — bonnes notes : médiane 23% [p10 22% – p90 24%] ; part fautive médiane 9% [p90 11%]

| Levier | Rang médian | p10–p90 | Top 4 |
|---|---|---|---|
| forecast_pin | 1 | 1–2 | 100% |
| brief_cap | 2 | 1–2 | 100% |
| evidence_orchestrator | 3 | 3–3 | 100% |
| s39_forecast | 4 | 4–6 | 63% |
| number_sanitizer | 5 | 4–7 | 15% |
| time_bounds | 6 | 4–7 | 13% |
| question_verifier | 7 | 5–7 | 8% |
| glm_json_fix | 8 | 8–8 | 0% |
| corroboration | 10 | 9–13 | 0% |
| routing_allowlist | 11 | 9–14 | 0% |
| news_lane | 11 | 9–14 | 0% |
| judge_independence | 12 | 10–15 | 0% |
| final_judge | 12 | 10–14 | 0% |
| composition_contract | 13 | 10–14 | 0% |
| stage_contracts | 14 | 12–15 | 0% |

## Sensibilité du plan complet aux paramètres incertains (Spearman avec % de bonnes notes)

| Paramètre | ρ |
|---|---|
| q_well | +0.58 |
| news_base | -0.01 |
| route_bad | +0.10 |
| c_core | +0.58 |
| s39_base | +0.16 |
| da_base | -0.01 |
| q_base | +0.05 |
| fab | -0.04 |
| eff_base | +0.10 |

## Seuil de la barrière (plan complet)

| Seuil | Publiées | Bonnes | Fautives |
|---|---|---|---|
| 66 | 28% | 25% | 9% |
| 68 | 27% | 25% | 10% |
| 70 | 26% | 23% | 9% |
| 72 | 25% | 22% | 10% |
| 74 | 25% | 23% | 9% |
| 76 | 24% | 23% | 6% |

Sujets simulés au total : ~6.7 millions.
