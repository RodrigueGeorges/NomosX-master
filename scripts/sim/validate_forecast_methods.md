# Validation empirique des méthodes d'agrégation et de calibration de NomosX

Données : 573 questions résolues de ForecastBench (2024-07-21), 4782 prévisions individuelles de superprévisionnistes (57 questions de marché, 516 questions de données). Brier moyen, IC à 95 % par bootstrap.

## 1. Agréger 3 prévisionnistes (comme NomosX)

| Méthode | Brier, toutes questions | Brier, questions de marché | Brier, questions de données |
|---|---|---|---|
| Un seul prévisionniste | 0.1267 [0.1157–0.1383] | 0.0958 | 0.1301 |
| Moyenne simple | 0.1207 [0.1093–0.1320] | 0.0878 | 0.1244 |
| Médiane | 0.1197 [0.1088–0.1310] | 0.0886 | 0.1231 |
| Moyenne en logit | 0.1208 [0.1086–0.1324] | 0.0877 | 0.1245 |
| Code NomosX actuel (poids de confiance, arrondi, bornes 5-95 %) | 0.1219 [0.1106–0.1335] | 0.0883 | 0.1256 |
| NomosX sans poids de confiance (poids égaux) | 0.1217 [0.1103–0.1330] | 0.0882 | 0.1254 |
| NomosX avec bornes 2-98 % au lieu de 5-95 % | 0.1210 [0.1096–0.1332] | 0.0878 | 0.1247 |

## 2. Combien de prévisionnistes ? (moyenne en logit)

| Membres | Brier | Gain vs 1 |
|---|---|---|
| 1 | 0.1266 | 0 % |
| 2 | 0.1224 | 3 % |
| 3 | 0.1208 | 5 % |
| 4 | 0.1201 | 5 % |
| 5 | 0.1195 | 6 % |
| 7 | 0.1191 | 6 % |

## 3. Calibration (validation croisée à 5 plis, ensemble de 3)

| Méthode | Brier [IC 95 %] |
|---|---|
| Sans calibration (état actuel : Platt identité, jamais ajusté) | 0.1171 [0.1053–0.1296] (+0.0 %) |
| Extrémisation apprise (facteur d sur le pli d'entraînement) | 0.1166 [0.1037–0.1300] (+0.4 %) |
| Platt global (code NomosX fitPlatt) | 0.1162 [0.1037–0.1288] (+0.8 %) |
| Platt hiérarchique par source (pente globale, ordonnée par source) | 0.1119 [0.0992–0.1258] (+4.4 %) |

Facteur d'extrémisation appris par pli : 1.25, 1.35, 1.45, 1.55, 1.55.

## 4. Composition du trio (Brier individuel réel du classement ForecastBench, corrélation des erreurs 0,5)

Échelle du classement : médiane des superprévisionnistes = 0,103 ; meilleur système = 0,094.

| Trio | Brier estimé |
|---|---|
| Trio actuel : glm-5 + kimi-k3 + deepseek-v4-pro | 0.133 |
| deepseek remplacé par gemini-3.5-flash | 0.126 |
| + 2 essais par prévisionniste | 0.126 |
| Trio avec recherche web en ligne : kimi + gemini-3.8-flash + gpt-5.5 | 0.119 |
| idem + 2 essais | 0.118 |

Sensibilité à la corrélation (trio actuel) : ρ=0,3 → 0.129 ; ρ=0,7 → 0.137.
