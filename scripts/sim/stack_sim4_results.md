# Simulateur v4 — modèle par étapes (calibré runs 11-12)

Posterior (médiane [p10-p90]) : q_well 0.43 [0.23-0.53], c_break 0.50 [0.35-0.63], da_base 46.06 [39.22-49.36], q_base 65.87 [62.83-67.52], fab 0.43 [0.32-0.66]

## Actuel vs ensemble complet

| Config | Publiées | Bonnes | Part fautive | ≥1 bonne / cycle de 3 | Coût/sujet | min/sujet |
|---|---|---|---|---|---|---|
| Actuel (run 12) | 1% | 0% | 70% | 1% | $0.17 | 39 |
| Tout l'ensemble | 62% | 62% | 0% | 94% | $0.33 | 32 |

## Robustesse : part des sujets où chaque levier livré fonctionne vraiment

(run 12 : P0-A et P0-B livrés mais inopérants → l'efficacité réelle d'un levier n'est pas 100 %)

| Config | Publiées | Bonnes | Part fautive | ≥1 bonne / cycle de 3 | Coût/sujet | min/sujet |
|---|---|---|---|---|---|---|
| Ensemble, efficacité 100% | 64% | 64% | 1% | 95% | $0.33 | 32 |
| Ensemble sans contrats, efficacité 100% | 66% | 63% | 5% | 95% | $0.32 | 32 |
| Ensemble, efficacité 80% | 38% | 37% | 3% | 75% | $0.29 | 34 |
| Ensemble sans contrats, efficacité 80% | 49% | 37% | 26% | 75% | $0.29 | 33 |
| Ensemble, efficacité 60% | 21% | 20% | 4% | 49% | $0.25 | 36 |
| Ensemble sans contrats, efficacité 60% | 34% | 20% | 41% | 48% | $0.25 | 35 |
| 4 premiers leviers, efficacité 70 % | 5% | 4% | 3% | 13% | $0.14 | 28 |
| 6 premiers leviers, efficacité 70 % | 11% | 11% | 5% | 28% | $0.19 | 34 |
| 8 premiers leviers, efficacité 70 % | 15% | 14% | 6% | 36% | $0.21 | 36 |
| 9 premiers leviers, efficacité 70 % | 21% | 20% | 2% | 49% | $0.24 | 37 |

## Où meurent les sujets (part des sujets lancés)

| Étape | Actuel | Ensemble |
|---|---|---|
| S0 question | 0% | 10% |
| S1 corpus | 50% | 9% |
| S2 thesis | 0% | 8% |
| S4 red team | 45% | 0% |
| S5 quant | 2% | 8% |
| S7 contracts | 0% | 2% |
| S7 quality | 2% | 1% |
| published | 1% | 62% |

## Feuille de route (ordre glouton : gain de bonnes notes par jour de dev)

| # | Levier | Jours | Bonnes | Part fautive | ≥1 bonne / cycle |
|---|---|---|---|---|---|
| 1 | Contrats d'étape vérifiés par la barrière (déterministe) : thesis.origin=forecast, horizon futur, p ∈ [0,1 ; 0,9], 0 chiffre non sourcé, ≥1 série, mots ≤ plafond | 1.0 (cumul 1.0) | 0% | 17% | 0% |
| 2 | Thèse T1 = P(forecastQuestion) liée par le juge d'hypothèses ; substitution contrôlée contre la forecastQuestion | 1.5 (cumul 2.5) | 2% | 8% | 6% |
| 3 | Gardes déterministes de question : horizon futur (date du jour injectée), sujet du signal présent, p estimé ∈ [0,15 ; 0,85] | 0.5 (cumul 3.0) | 4% | 3% | 10% |
| 4 | Format brief plafonné à 3 500 mots, budget temps réservé à la synthèse prospective | 0.5 (cumul 3.5) | 6% | 1% | 16% |
| 5 | Planificateur de données : série DBnomics/Eurostat trouvée pour tout sujet (budgets, dépenses…) | 1.0 (cumul 4.5) | 10% | 5% | 26% |
| 6 | Voie actualité : SearXNG auto-hébergé + quota de sources récentes (< 18 mois) pour les sujets breaking | 2.0 (cumul 6.5) | 23% | 5% | 54% |
| 7 | Nettoyeur de chiffres avant le DA : tout nombre non sourcé est sourcé ou supprimé | 1.0 (cumul 7.5) | 30% | 5% | 66% |
| 8 | Filtre de pertinence : 0 résultat → replanification, jamais « top 50 » | 0.5 (cumul 8.0) | 34% | 6% | 72% |
| 9 | Agent « bureau des questions » : 3 candidates, vérificateur d'une autre famille, choix par un juge distinct | 2.0 (cumul 10.0) | 50% | 1% | 88% |
| 10 | Confiance et couverture calculées (pas auto-déclarées) dans l'encadré méthode | 0.5 (cumul 10.5) | 54% | 1% | 90% |
| 11 | Scout piloté par la forecastQuestion et ses moteurs (plus par la question de recherche) | 1.0 (cumul 11.5) | 60% | 1% | 94% |
| 12 | Red team sur le plan (thèse, moteurs, chiffres prévus) avant rédaction | 1.5 (cumul 13.0) | 63% | 1% | 95% |
| 13 | Réparation chirurgicale : patchs ciblés sur les objections, re-DA seulement sur les passages modifiés | 1.5 (cumul 14.5) | 63% | 1% | 95% |
| 14 | Swarm : relance du prévisionniste manquant au lieu de sauter l'élection | 0.5 (cumul 15.0) | 63% | 1% | 95% |

## Si on saute un levier (depuis l'ensemble complet)

| Levier retiré | Bonnes | Part fautive |
|---|---|---|
| forecast_thesis | 5% (-57%) | 0% |
| quant_coverage | 35% (-27%) | 1% |
| question_desk | 43% (-19%) | 5% |
| news_lane | 44% (-18%) | 1% |
| number_sanitizer | 57% (-5%) | 2% |
| fq_scout | 58% (-3%) | 1% |
| det_guards | 61% (-1%) | 2% |
| relevance_fix | 61% (-1%) | 1% |
| surgical_repair | 62% (+0%) | 1% |
| swarm_floor | 62% (+1%) | 1% |
| computed_conf | 62% (+1%) | 1% |
| brief_cap | 64% (+2%) | 1% |
| stage_contracts | 64% (+2%) | 4% |
| outline_redteam | 64% (+2%) | 1% |

## Seuil de la barrière (ensemble complet)

| Seuil | Publiées | Bonnes | Part fautive |
|---|---|---|---|
| 66 | 65% | 65% | 1% |
| 68 | 65% | 65% | 1% |
| 70 | 65% | 65% | 1% |
| 72 | 64% | 64% | 1% |
| 74 | 64% | 63% | 1% |
| 76 | 62% | 62% | 1% |
