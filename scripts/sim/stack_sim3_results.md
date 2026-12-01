# Simulateur v3 — calibré sur le run 11

## Calibration ABC sur le run 11 (posteriori : moyenne [5e–95e centile])
| Paramètre | Valeur |
|---|---|
| src_base | 57.53 [55.88 – 59.69] |
| da_base | 31.45 [22.02 – 40.86] |
| judge_sd | 6.22 [2.58 – 9.68] |
| planner_wellposed | 0.19 [0.02 – 0.37] |
| fake_prob_penalty | 10.54 [1.87 – 19.10] |

## Configuration du run 11 (contrôle : doit reproduire ~0 publication, qualité ~66)
publiées 1% | bonnes 0% | fautives 93% | qualité moy. 64.0 | DA moy. 44 | Brier 0.257 | 2.61 $/run | 78 min | 2610.0 $/bonne note

## Meilleure configuration (fautives <= 8 %, Brier <= 0,225)
publiées 27% | bonnes 27% | fautives 2% | qualité moy. 73.1 | DA moy. 62 | Brier 0.224 | 3.12 $/run | 57 min | 11.7 $/bonne note

| Réglage | Valeur |
|---|---|
| holdout_regen | 0 |
| blind_supervisor | 1 |
| question_verifier | 1 |
| judge_ensemble | 1 |
| radar_questions | 1 |
| forecast_as_thesis | 1 |
| elector_always | 0 |
| embed_fix | 1 |
| searxng_fix | 1 |
| docling_fix | 1 |
| quant_core | 1 |
| spec_everywhere | 1 |
| honest_probs | 1 |
| supervisor | 1 |
| n_forecasters | 5 |
| regen | gated |
| quality_th | 75 |

## Valeur de chaque levier (retour à la valeur du run 11, depuis la meilleure config)
| Levier | Bonnes notes perdues |
|---|---|
| Cœur quantitatif : séries réelles (DBnomics, FRED, Eurostat) | +22% |
| Embeddings réparés (0 vecteur nul) | +19% |
| La prévision sur la question devient la thèse ; la liaison ne porte que sur les prémisses factuelles | +19% |
| SearXNG auto-hébergé et joignable | +18% |
| Probabilités de scénario honnêtes (5be1d62) | +16% |
| Docling stable (texte intégral) | +12% |
| Sujets issus du radar + forecastQuestion (au lieu du planificateur hebdomadaire) | +7% |
| Vérificateurs de question avant run (ambiguïté, résolvabilité, biais « ça arrive ») | +6% |
| Superviseur aveugle aux probabilités (résumé des arguments, pas la fourchette des votes) | +1% |
| questionSpec propagée à la régénération et au contrôle de substitution | +1% |
| Superviseur d'arbitrage des prévisionnistes | +1% |
| n_forecasters -> 3 | +1% |
| regen -> always | +0% |
| Barrière de qualité = moyenne de 3 juges de familles différentes (au lieu d'un score composite à un juge) | -1% |
| quality_th -> 70 | -34% |

## Chaque levier seul, depuis le run 11
| Levier | Bonnes notes publiées |
|---|---|
| Cœur quantitatif : séries réelles (DBnomics, FRED, Eurostat) | 1% |
| Embeddings réparés (0 vecteur nul) | 0% |
| SearXNG auto-hébergé et joignable | 0% |
| Élection Monte Carlo toujours exécutée (plus de probabilités éditoriales) | 0% |
| Docling stable (texte intégral) | 0% |
| Probabilités de scénario honnêtes (5be1d62) | 0% |
| Vérificateurs de question avant run (ambiguïté, résolvabilité, biais « ça arrive ») | 0% |
| Sujets issus du radar + forecastQuestion (au lieu du planificateur hebdomadaire) | 0% |
| Régénération : sélection par un juge, barrière par un juge indépendant (contre la malédiction du gagnant) | 0% |
| La prévision sur la question devient la thèse ; la liaison ne porte que sur les prémisses factuelles | 0% |
| Superviseur aveugle aux probabilités (résumé des arguments, pas la fourchette des votes) | 0% |
| Barrière de qualité = moyenne de 3 juges de familles différentes (au lieu d'un score composite à un juge) | 0% |
| questionSpec propagée à la régénération et au contrôle de substitution | 0% |
| Superviseur d'arbitrage des prévisionnistes | 0% |
