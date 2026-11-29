# Validation du simulateur v4

## 1. Identifiabilité (largeur p10-p90 du posterior / largeur du prior)

- q_well : 0.71
- c_break : 0.55
- da_base : 0.29
- q_base : 0.24
- fab : 0.48

## 2. Contrôle prédictif a posteriori (run 12 : 4 sujets breaking)

- P(corpus OK = 2/4) simulé : 34% (observé : 2)
- P(tous les sujets écrits échouent au DA | 2 écrits) : 79%
- P(0 publication) : 97% (observé : 0)
- Qualité jugée moyenne simulée : 57 [p10 49 – p90 66] (observé : 57)

## 3. Validation croisée : calibré sur le run 11 seul → prédiction du run 12

- Corpus refusé (moyenne sur 4) : prédit 2.0, observé 2
- Qualité jugée : prédit 57 [p10 48 – p90 66], observé 57
- P(0 publication) : prédit 96%, observé 0 publication

## 4. Robustesse du classement des leviers (efficacités tirées au hasard dans [0,4 ; 1] par levier, 40 tirages)

| Levier | Rang médian | Rang p10–p90 | Dans le top 4 |
|---|---|---|---|
| forecast_thesis | 1 | 1–1 | 100% |
| quant_coverage | 2 | 2–3 | 100% |
| question_desk | 3 | 3–4 | 100% |
| news_lane | 4 | 3–4 | 98% |
| number_sanitizer | 6 | 5–10 | 0% |
| det_guards | 6 | 5–11 | 0% |
| fq_scout | 7 | 5–9 | 2% |
| brief_cap | 9 | 7–12 | 0% |
| surgical_repair | 9 | 5–12 | 0% |
| outline_redteam | 10 | 7–13 | 0% |
| relevance_fix | 10 | 7–12 | 0% |
| computed_conf | 12 | 8–13 | 0% |
| swarm_floor | 12 | 9–14 | 0% |
| stage_contracts | 14 | 11–14 | 0% |
