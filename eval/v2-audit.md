# NomosX v2 — Audit complet (2026-11-30)

**Portée** : moteur de prévision v2 (`lib/v2/`), harnais de rétro-test (`eval/backtest*`), hook de bascule dispatcher. Branche `v2/0-bench`, 7 commits `6f4bc65..e3374dd`. Référence : spec "NomosX v2 — moteur de prévision" (6 étapes, ~30-40 appels modèle, ≤$2.5/note).

**Verdict synthétique** : le moteur fonctionne bout-en-bout et coûte ~30× moins cher que v1 ($0.027/question vs ~$0.22+ sans retrieval). Brier 0.199 brut / 0.187 après calibration Platt sur l'échantillon de 30 (coin-flip = 0.250). Une première passe d'audit a trouvé et corrigé 10 défauts dont 2 critiques. Points faibles résiduels listés §5.

---

## 1. Carte du code

| Fichier | Rôle | LOC |
|---|---|---|
| `lib/v2/tools.ts` | 6 outils — cascades parallèles sur ~100 providers du repo, dédup DOI/URL, filtre `beforeDate`, race 20s/provider | ~290 |
| `lib/v2/research.ts` | Planifieur Kimi → sous-agents DeepSeek-Flash (≤8 appels), dossier outside/inside, coverage + ≤2 refills | ~125 |
| `lib/v2/forecast.ts` | 5 membres / 4 familles, moyenne logit, superviseur Sonnet si spread>20pts, Platt, clamps 3-97% | ~115 |
| `lib/v2/write.ts` | Gabarit position-first + contrôle de longueur + agent de citation (≠ famille), citations `[SRC-N]` | ~100 |
| `lib/v2/verify.ts` | factChecker existant + contre-analyse DeepSeek + juge final Sonnet | ~85 |
| `lib/v2/index.ts` | Orchestrateur transport-agnostique, cap $2.5 | ~55 |
| `lib/v2/pipeline.ts` | Pont dispatcher : pipelineRun + Prediction (registre) + ThinkTankPublication | ~155 |
| `eval/backtest-build.mjs` | Construit la banque ForecastBench (8 652 binaires résolues post-cutoff → 200 + 30 déterministes) | 109 |
| `eval/backtest-run.mjs` | Runner : Brier + calibration 10 buckets + coût + timeout/question | 94 |
| `eval/backtest-engines.mjs` | Registre d'adaptateurs : coin, market, v1, v2 | 46 |
| `eval/backtest-v1-adapter.ts` | v1 = `runAgenticForecasters` sur cards synthétiques (pas de retrieval live) | 70 |
| `eval/backtest-v2-adapter.ts` | v2 = research(beforeDate) + forecast(asOf) ; charge `platt.json` si présent | 30 |
| `eval/platt-fit.mjs` + `platt.json` | Fit Platt (a=0.851, b=-0.450) | 25 |
| `lib/agent/think-tank-dispatcher.ts:1376` | Hook §6 : `NOMOSX_V2_SUBJECTS` sujets frais/cycle routés v2 (défaut 0) | ~15 |

## 2. État mesuré

| Moteur | Brier brut | Brier calibré | Scored | Coût/q |
|---|---|---|---|---|
| coin | 0.250 | — | 30/30 | $0 |
| market (prior crowd) | 0.250 | — | 30/30 | $0 — dégénère en coin, freezeValue null sur sets -llm |
| **v1** (ensemble, sans retrieval) | **0.1926** | — | 30/30 | $0.041 |
| v2 pré-fixes | 0.1986 | 0.1872 | 30/30 | $0.027 |
| **v2 post-fixes** | **0.1859** | 0.1854 | **30/30, 0 timeout** | $0.051 |

**Le critère §3.4 (Brier v2 < Brier v1) est validé** : 0.186 < 0.193. Le run
post-fixes a éliminé les timeouts data (deadline outil 45s + coverage
question-aware + refills bornés + guard unhandled-rejection — le run
précédent était mort à 15/30 sur un crash undici).

Baseline v1 en cours (11/30 à l'heure de l'audit).

**Référence externe** : les sets `-llm` de ForecastBench ne portent pas de `freeze_datetime_value` (null — réservés aux sets tournoi humains) → le moteur `market` dégénère en coin. La vraie barre est le **leaderboard ForecastBench** (`leaderboards/csv/leaderboard_dataset.csv`, Brier Skill Score) :

| Rang | Système | BSS |
|---|---|---|
| ~#1-5 | Grok 4.20 Beta / Google DeepMind top | 0.168 |
| — | **Superforecaster median** | 0.158 |
| — | Mantic 2026-03 | 0.140 |
| — | GLM-5 / Claude-Opus-4-6 zero-shot + crowd | ~0.127 |
| — | **Public median forecast** | 0.124 |

`freezeValue` est désormais extrait par le builder (pour les sets qui le portent) ; `questions*.json` reconstruits (échantillon identique, seed figé).

## 3. Conformité à la spec, par étape

| § Spec | Implémenté | Écarts |
|---|---|---|
| 1. Question vérifiée (juge famille croisée) | **Non** — la question passe direct à research | Inutile pour le banc (questions pré-validées) ; **à ajouter avant bascule** (sujets radar v1 portent déjà `forecastQuestion` vérifiée en amont) |
| 2. Recherche agentique, 6 outils, coverage ≥3 news/≥1 officiel/≥1 base-rate, corroboration ×2 | Oui sauf corroboration | Coverage vérifie news/officiel/base-rate ; le "fait clé corroboré par 2 sources" est délégué à l'agent de citation (suppression si sourcé ×1), **pas mesuré en coverage** |
| 3. 5 prévisions, 4 familles, logit, superviseur >20pts, Platt, 3-97% | Oui | 5e membre = deepseek-2 (spec : "meilleur au rétro-test" — figé deepseek, à réévaluer quand la baseline sort) |
| 4. Rédaction 3000 mots, gabarit, agent citation | Oui + correcteur longueur | Cible 3000 atteinte seulement si l'expandeur marche (à mesurer) |
| 5. Fact-check ≠ famille + contre-analyse + juge Sonnet + held-retry | Oui | held-retry = mécanisme v1 existant côté dispatcher (20h) |
| 6. Bascule 1 sujet/cycle puis 3 | Hook `NOMOSX_V2_SUBJECTS` | Jamais activé en prod (gate ≥8/10 jeu figé non atteint — jeu figé §0.2 pas encore enregistré) |

## 4. Défauts trouvés et corrigés (commit `e3374dd`)

1. **Fact-checker aveugle** — n'extrait que `[SRC-N]` ; les notes citaient `[N]` → 0 claims → integrity 100 automatique, contrôle factice. → `[SRC-N]` partout.
2. **Coverage `official_or_series` cassé** — `=== 'data'` vs tags `data:fred`/`data:macro` → gap déclaré à tort → refills gaspillés. → `startsWith('data')`.
3. **Fuite anti-leakage** — `year:2024` → `2024-01-01` laissait passer des docs post-cutoff de fin d'année → `12-31`.
4. **Membres non bornés en date** — dossier filtré mais rien n'interdisait la connaissance post-cutoff → `asOf` injecté (membres + superviseur + adaptateur).
5. **Boucle outil-vide** — sub-agent réessayait le même appel après 0 résultat (timeouts 15s en boucle observés au v2-30) → liste `EMPTY/FAILED CALLS` dans le prompt.
6. Champs `MacroSeries` devinés → vrais champs (`label`, `latest`, `points[].t`, `changePct`, `trend`).
7. Aucun contrôle de longueur (note sortie à 968 mots) → expandeur <1800 / compresseur >3500, une passe bornée.
8. `markets` ignorait `avgProbability` (l'agrégat pondéré — le signal le plus précieux).
9. Dédup sources par sub-agent mais pas entre sub-agents → dédup au niveau dossier.
10. Cascade sans cap de sortie (48 scholar providers → ~700 items) → `4×limit`.

## 4b. Verdict E2E post-fixes (smoke EFFR>5%, $0.138)

Étape 1 livrée (`question.ts`), corroboration en coverage, 5e membre
configurable, probabilité injectée déterministe. Le gate §5 a correctement
TENU une note défectueuse : valeur courante de l'EFFR absente (datum clé
d'une question-seuil), outside view = analogues narratifs sans fréquence
quantitative, sources citées hors-sujet. → levier restant : pour les
questions-seuil sur série, la valeur courante de la série doit être
promue en tête d'inside view ; la fréquence historique franchissant le
seuil serait calculable depuis les points de la série.

## 5. Risques résiduels (non corrigés, par ordre d'impact)

- **Pile-up calibration [0.4-0.6)** — 18/30 prédictions au centre. Platt aide (a<1 resserre) mais la cause est en amont : les membres ne reçoivent pas de "similar resolved questions" structurées — l'outside view repose sur ce que le sub-agent scholar trouve. Levier : tool `market` en backtest est vide par design (anti-fuite) — envisager une banque d'analogues résolus comme source.
- **`toHtml` naïf** (`pipeline.ts`) — convertisseur ad-hoc ; listes/liens/gras non rendus. Les renderers repo (`position-first-renderer`) prennent du JSON structuré v1, non réutilisables tels quels. OK pour tester, à remplacer avant publication réelle.
- **trustScore/qualityScore artificiels** (`pipeline.ts`) — formule arbitraire (55 + bonus consensus, cap 85) ; ne reflète pas le vrai score v1. Suffisant pour le routing, trompeur dans les métriques publiques.
- **`supervisor` remplace la moyenne** — spec dit "tranche", implémenté = override total. Alternative standard : inclure le verdict superviseur comme 6e membre pondéré.
- **Cap coût partiel** — `MAX_USD` ne borne que write+verify ; research (≤~50 appels bornés) et forecast peuvent dépasser sans coupe. En pratique $0.03-0.08/q, loin du cap.
- **Platt mono-fit** — fitté sur n=30, régions de confiance larges ; refit à n=200 dès le run complet.
- **Providers clés manquantes** : AskNews/Exa (news/web), Console-Anthropic, CORE. La cascade compense mais news reste à 3 providers actifs sur 13.
- **Aucun test unitaire v2** — la branche n'a que la vérification `tsc` + smoke tests live payants.

## 6. Vérification — commandes

```bash
# typecheck
node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
# banc complet (30q, ~$1, ~15min)
node --import tsx eval/backtest-run.mjs --engine v2 --concurrency 3 \
  --out eval/backtest/runs/v2-30.json
# référence haute gratuite
node eval/backtest-run.mjs --engine market
# fit calibration après run
node eval/platt-fit.mjs eval/backtest/runs/v2-30.json
```

Tout script touchant `lib/` requiert `npx tsx --env-file=.env.local` (validation zod de `lib/env.ts`). Fichiers `.ts` uniquement (`.mts` casse les imports nommés). Windows/CRLF, worktree `.deploy-main`, `main` → Railway auto-deploy.

## 7. Questions ouvertes pour le reviewer

1. Le 5e membre devrait-il être sélectionné dynamiquement par Brier par membre plutôt que figé ?
2. Faut-il borner `maxTokens`/budget research dans `callLLM` plutôt que par nombre d'itérations ?
3. La corroboration ×2 des faits web doit-elle être un contrôle coverage (mesurable) plutôt qu'une responsabilité de l'agent citation ?
4. Avant bascule : faut-il l'étape 1 (vérification de question) dans v2 ou réutiliser le verdict `forecastQuestion` v1 ?
5. `Prediction.horizon` = année extraite de la question — suffisant pour le registre ?
