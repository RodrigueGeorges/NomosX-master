# Simulateur v8 — défauts audités le 01/12, correctifs, ancien pipeline complet, moteur v2

Posterior : eff 0.58 [0.40–0.78], eff_new 0.76 [0.43–0.86], q_well 0.46 [0.33–0.70], c_core 0.78 [0.56–0.87], s39 0.49 [0.35–0.58]

Calibration : 6,000 tirages pondérés par la vraisemblance des 18 sujets observés (taille effective 73), 300 tirages a posteriori, 150 cycles de 15 candidats par tirage.

| Lot | Observé (corpus/S39/délai/HELD/publié) | Prédit |
|---|---|---|
| run 11 (6 académiques) | 0/0/0/6/0 | 0.2/0.3/0.0/5.5/0.0 |
| run 12 (4 breaking) | 2/0/0/2/0 | 2.1/1.2/0.0/0.7/0.0 |
| runs 13-17 (5 breaking) | 3/2/0/0/0 | 2.6/1.5/0.0/0.9/0.0 |
| canaries 9-10 (3) | 0/1/1/1/0 | 1.4/0.8/0.3/0.4/0.0 |
| 30/11, main A-4 (4 jugeables) | 1/0/0/3/0 | 1.0/0.2/0.5/1.4/0.8 |

## Résultats (médiane [p10–p90] sur l'incertitude des paramètres)

| Configuration | Cycles avec ≥1 bonne note | Bonnes notes / cycle | Fautives | $ / bonne note | min / sujet (p90) | Brier des notes publiées |
|---|---|---|---|---|---|---|
| Aujourd'hui : main (phases A-4 de Devin, non vérifiées) + défauts de l'audit | 51% [30%–61%] | 0.6 [0.3–0.8] | 25% [16%–36%] | 7.0 [5.5–13.4] | 141 [89–157] | 0.134 [0.125–0.145] |
| + les 8 correctifs de l'audit | 61% [40%–73%] | 0.8 [0.5–1.1] | 23% [15%–36%] | 5.5 [4.1–10.0] | 139 [85–157] | 0.130 [0.120–0.141] |
| + recherche guidée par la question (ancien pipeline) | 65% [44%–77%] | 0.9 [0.5–1.2] | 21% [12%–31%] | 4.9 [3.7–8.8] | 138 [88–154] | 0.127 [0.119–0.136] |
| + jeu figé et vérification des PR | 95% [92%–98%] | 1.9 [1.7–2.1] | 9% [6%–12%] | 2.1 [1.9–2.5] | 70 [66–131] | 0.127 [0.118–0.137] |
| + bureau de la question et sondage typé (ancien pipeline complet) | 99% [97%–100%] | 2.3 [2.1–2.4] | 5% [4%–7%] | 1.8 [1.7–2.1] | 69 [66–134] | 0.127 [0.118–0.136] |
| Moteur v2, outils actuels gratuits | 99% [98%–100%] | 2.4 [2.2–2.5] | 4% [2%–5%] | 1.9 [1.8–2.1] | 54 [53–57] | 0.120 [0.113–0.129] |
| Moteur v2 + AskNews | 99% [98%–100%] | 2.4 [2.2–2.5] | 4% [2%–5%] | 1.9 [1.8–2.0] | 54 [52–57] | 0.119 [0.112–0.126] |
| Moteur v2 + AskNews + Parallel ou Exa | 99% [98%–100%] | 2.4 [2.2–2.5] | 4% [2%–5%] | 1.9 [1.8–2.0] | 54 [52–57] | 0.116 [0.110–0.124] |
| Moteur v2 + AskNews + Parallel ou Exa + un modèle de pointe dans l'ensemble | 99% [97%–100%] | 2.4 [2.2–2.5] | 4% [2%–5%] | 1.9 [1.8–2.1] | 54 [52–57] | 0.114 [0.109–0.122] |

Cohérence avec la session du 30/11 (environ 5 lancements jugeables, 0 publication) : le modèle donne P(0 bonne note sur 5 sujets) = 41% (médiane).

## Stress (composants neufs à 50-80 %, correcteurs plus faibles et corrélés, bureau de la question qui rate 25 %)

| Configuration | Cycles avec ≥1 bonne note | Bonnes notes / cycle | Fautives |
|---|---|---|---|
| + les 8 correctifs de l'audit | 31% [15%–41%] | 0.4 [0.2–0.5] | 26% [14%–42%] |
| + bureau de la question et sondage typé (ancien pipeline complet) | 83% [72%–88%] | 1.3 [1.1–1.5] | 10% [6%–14%] |
| Moteur v2 + AskNews | 87% [79%–93%] | 1.5 [1.3–1.6] | 6% [3%–10%] |
| Moteur v2 + AskNews + Parallel ou Exa + un modèle de pointe dans l'ensemble | 87% [80%–92%] | 1.5 [1.3–1.7] | 6% [3%–9%] |

## Où chaque architecture perd encore des sujets (part des sujets lancés)

- Aujourd'hui : main (phases A-4 de Devin, non vérifiées) + défauts de l'audit : corpus 22%, S39 3%, délai 0%, retenus 42% (défaut caché bloqué 18%, actualité récente < 3 7%, prévision non chiffrée/contradictoire 5%), publiés 31%
- + bureau de la question et sondage typé (ancien pipeline complet) : corpus 5%, S39 1%, délai 0%, retenus 14% (défaut caché bloqué 8%, prévision non chiffrée/contradictoire 2%, qualité < barre 2%), publiés 80%
- Moteur v2 + AskNews + Parallel ou Exa + un modèle de pointe dans l'ensemble : corpus 4%, S39 0%, délai 0%, retenus 12% (défaut caché bloqué 6%, prévision non chiffrée/contradictoire 2%, longueur > 3 500 1%), publiés 84%

## Sensibilité du moteur v2 complet (corrélation de rang avec les bonnes notes par cycle)

eff_new +0.52, fz +0.41, da0 +0.25, ob +0.22, news_old -0.10, f_num +0.10, q_well -0.09, tier_pen +0.09
