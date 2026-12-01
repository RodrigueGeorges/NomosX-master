# Simulateur v9 — précision du moteur de prévision, technologie par technologie

20,000 tirages. Brier : plus bas = mieux. Repères ForecastBench : superprévisionnistes 0,096, grand public 0,121.

| Étape cumulée | Brier médian [p10–p90] | P(Brier ≤ 0,096) | Coût ajouté / note | Minutes ajoutées |
|---|---|---|---|---|
| Un modèle seul, sans recherche | 0.147 [0.138–0.158] | 0% | — | — |
| + Recherche agentique guidée par la question (v2) | 0.129 [0.120–0.138] | 0% | 0.25 $ | 6 |
| + État de croyance mis à jour pas à pas (BLF) | 0.122 [0.114–0.131] | 0% | 0.10 $ | 4 |
| + Vue extérieure : questions similaires résolues, fréquences de base, cote de marché | 0.116 [0.108–0.124] | 0% | 0.05 $ | 2 |
| + Ensemble décorrélé de 5 prévisionnistes sur 4 familles | 0.112 [0.104–0.120] | 0% | 0.25 $ | 2 |
| + Calibration hiérarchique par domaine (Platt), bornes | 0.108 [0.101–0.116] | 1% | 0.00 $ | 0 |
| + Prévisionniste entraîné par RL dans l'ensemble (Foresight-32B, puis modèle maison) | 0.106 [0.099–0.113] | 4% | 0.05 $ | 1 |
| + Voie quantitative : modèles de fondation de séries temporelles (Chronos-2, TimesFM) | 0.104 [0.097–0.111] | 8% | 0.02 $ | 1 |
| + Un modèle de pointe de plus dans l'ensemble | 0.103 [0.096–0.110] | 12% | 0.15 $ | 0 |

Ce que coûte le retrait d'une technologie (moteur complet moins une) :

| Retirée | Brier médian | Écart |
|---|---|---|
| Recherche agentique guidée par la question (v2) | 0.112 | +0.009 |
| État de croyance mis à jour pas à pas (BLF) | 0.107 | +0.004 |
| Vue extérieure : questions similaires résolues, fréquences de base, cote de marché | 0.107 | +0.004 |
| Calibration hiérarchique par domaine (Platt), bornes | 0.106 | +0.003 |
| Ensemble décorrélé de 5 prévisionnistes sur 4 familles | 0.105 | +0.002 |
| Voie quantitative : modèles de fondation de séries temporelles (Chronos-2, TimesFM) | 0.105 | +0.002 |
| Prévisionniste entraîné par RL dans l'ensemble (Foresight-32B, puis modèle maison) | 0.104 | +0.001 |
| Un modèle de pointe de plus dans l'ensemble | 0.104 | +0.001 |
