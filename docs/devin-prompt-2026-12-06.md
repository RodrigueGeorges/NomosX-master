# Prompt Devin — NomosX v2, suite du 06/12/2026

Tu reprends NomosX (dépôt RodrigueGeorges/NomosX-master). Toute la base de travail est sur la branche `claude/v2-density-fix`, PR #53 vers `v2/0-bench`. Lis d'abord la description et les deux commentaires de la PR #53 : ils décrivent chaque changement et sa justification.

## Règles (non négociables)

- Une branche et une PR par lot, jamais de commit sur `main`. Pas de secret dans le dépôt.
- Ne jamais affaiblir la porte de publication pour faire passer une note. On corrige la note ou la chaîne, pas le seuil.
- Une note publiée n'est jamais mise à jour.
- Publication uniquement sur signal radar. Pas de relecture humaine dans la boucle de production.
- Chaque correctif a un test qui le verrouille. Avant chaque push : `tsc` (avec le client Prisma généré), Jest (`__tests__/lib/agent`, `__tests__/lib/llm`, `__tests__/lib/worker`), ESLint.
- Après chaque étape payante (run réel), un compte rendu court en français : ce qui a tourné, le coût, le résultat, ce qui a échoué.
- Arrête-toi et signale si une étape échoue. Ne passe pas à la suivante en espérant qu'elle compense.

## Étape 0 — Fusion et vérification réelle

1. Fusionne localement `v2/0-bench` et `claude/v2-density-fix`, puis génère Prisma (`npx prisma generate`).
2. Lance `tsc`. Claude n'a pas pu générer le client Prisma dans son environnement : 314 erreurs y masquaient le typage réel. Corrige toute erreur réelle dans les fichiers de la PR, notamment : `lib/agent/domain-calibration.ts` (requête `prisma.prediction`), `lib/agent/semantic-engine.ts`, `lib/agent/pipeline-steps/persistence-tail.ts`, `eval/editorial-bench.ts` (`prisma.thinkTankPublication`).
3. Lance les trois suites Jest. Le seul échec attendu est `validateSentinel › accepts a well-formed sentinel`, qui existe déjà sur la base : corrige-le aussi s'il est lié à une date en dur.
4. Fusionne la PR #53 dans `v2/0-bench` quand tout est vert.

## Étape 1 — Validations en conditions réelles (dans cet ordre, une seule fois chacune)

1. **Embeddings locaux.** Avec `EMBEDDING_BACKEND=local` :
   - `node --env-file=.env.local --import tsx scripts/reembed-sources.ts --check` : le modèle EmbeddingGemma-300M se télécharge, la paire liée doit être plus proche que la paire sans rapport.
   - Puis le même script sans `--check`, pour ré-embedder tout le stock.
   - Puis mets `EMBEDDING_BACKEND=local` sur le worker Railway. Vérifie la mémoire du conteneur (modèle q8, environ 300 Mo).
2. **Compresseur.** Rejoue `scripts/_test-compressor.tmp.ts` sur `scripts/output-funnel.html`. La compression doit être acceptée. Si elle est rejetée, rapporte le motif exact.
3. **Anthropic.** Un seul appel réel `fact_check` sur claude-sonnet-5-5, pour prouver que le correctif `thinking: disabled` fonctionne.
4. **Banc éditorial.**
   - `node --env-file=../.env.local --import tsx eval/editorial-bench.ts export 20`, puis pousse `eval/editorial-bench/notes/` sur une branche : Claude annotera les 20 notes selon `eval/editorial-bench/PROTOCOL.md`.
   - Lance `run --contract-only` (gratuit) et joins le tableau des éléments manquants.
   - N'active pas le jury en mode bloquant avant la calibration.
5. **Banc de prévision, 30 questions.** Utilise la commande de `eval/claude-handoff-2026-12-02.md`, avec les valeurs de gel désormais transmises au moteur.
   - Ne compare pas aux anciens scores, faussés par les dates non remplacées et l'absence de valeur de gel.
   - Critère : Brier sur les questions de marché sous 0,15. Si oui, lance les 200 questions. Sinon, arrête et rapporte.

## Étape 2 — Lot éditorial 2 : plan imposé et régénération ciblée

1. **Plan imposé avant la passe 3 de l'analyste.**
   - Construire un plan déterministe des sept éléments : synthèse en tête, taux de base, cœur chiffré, carte des acteurs, points de bascule, indicateurs à surveiller (dont les signaux conditionnels), conséquences pour le décideur.
   - Pour chaque élément, lister les [SRC-N] et les séries quantitatives qui le soutiennent.
   - Un élément sans preuve déclenche la recherche ciblée existante (NOT_REACHED) AVANT la passe 3.
   - La passe 3 reçoit le plan et doit remplir chaque élément avec ses preuves.
2. **Taux de base structuré.** Ajoute `baseRate: { referenceClass, frequency, period, source }` à l'analyste, rendu dans le bloc d'ancrage. Le contrôle `base_rate` de `lib/agent/editorial-contract.ts` lit ce bloc.
3. **Régénération ciblée après rendu.**
   - Si `stats.renderedContract.missing` n'est pas vide, un appel borné (~0,01 $) régénère uniquement les champs manquants (actorMap, recommendations, whatToWatch.conditional, baseRate), puis nouveau rendu et nouveau contrôle.
   - Couvre aussi la synthèse allégée (REFRAIN ou réserve de temps), qui ne produit pas de carte des acteurs.
   - Jamais de régénération complète pour une section manquante.
4. **Acte I.** Déplace « sujet détecté » et « équipe dédiée » dans le colophon : la note s'ouvre sur la synthèse.
5. **Critique.** `critic-block.ts` n'extrait les affirmations que des 6 000 premiers caractères de l'analyse. Découpe en blocs pour couvrir toute l'analyse.

Tests exigés :
- un plan avec un élément manquant émet une requête ciblée avant la passe 3 ;
- la régénération ciblée ajoute la carte des acteurs et fait passer le contrôle ;
- la synthèse allégée suivie de la régénération produit une note complète.

## Étape 3 — Prévision

1. **Votes par modèle.** Les prédictions ne gardent que la probabilité agrégée, ce qui empêche toute calibration par famille de modèles.
   - Ajoute une table `PredictionVote` (predictionId, family, provider, model, probability, confidence, searches) via une migration Prisma.
   - Écris-la à l'enregistrement des prédictions, à partir de `agenticResult.forecasters` et des croyances finales.
   - Ajoute la calibration par famille, qui s'active dès 30 votes résolus par famille, à côté de la calibration par domaine (`lib/agent/domain-calibration.ts`).
2. **Trio de prévisionnistes.** Après recharge de Kimi et GLM, vérifie dans un run que le trio choisi est glm + kimi + google.
   - Si un modèle de premier plan avec recherche web est disponible (gpt-5.5 ou gemini avec recherche), propose-le en remplacement de google et mesure-le sur le banc de 200.
   - Ne garde DeepSeek qu'en dernier recours : en mode JSON, le code le remplace par Flash, qui est faible en prévision (Brier 0,157 au classement ForecastBench).
3. **Moteur v2 et prix de marché.** Quand une valeur de gel ou un prix de marché existe, combine la prévision du moteur avec le prix de marché (moyenne en logit). Ajuste le poids sur le banc de 200, en validation croisée, jamais sur l'échantillon complet. Mesure avant et après.
4. **Recherche dans la boucle.**
   - Dans les runs réels, enregistre le nombre de requêtes et de résultats par prévisionniste (`forecasters[].searches`).
   - Si plus de la moitié des requêtes reviennent vides, rapporte quels fournisseurs répondent.

## Étape 4 — Jury éditorial

1. Calibration : `NOMOSX_JUDGE_POOL=deepseek,google,glm` (sans Anthropic, pour éviter l'auto-préférence sur les annotations de Claude).
2. Rejoue `eval/editorial-bench.ts run --jury` sur les 20 notes annotées. Rodrigue annote 6 notes à l'aveugle (`--annotator rodrigue`). Les annotations de Claude servent de référence seulement si elles s'accordent avec Rodrigue au moins aussi bien que le jury.
3. Ajoute un mode bloquant critère par critère, par exemple `NOMOSX_BINARY_JUDGE_ENFORCE=decision_ready,required_elements`. Le mode `enforce` actuel est global.
4. Ne rends bloquants que les critères dont le kappa atteint 0,6. Joins le tableau.

## Étape 5 — Exploitation

- Tavily : règle `TAVILY_RPS` selon le plan réel (1,5 par défaut, plan de base).
- Retire du `.env` de production les clés Cohere et OpenAI mortes, ou recharge-les. Ne laisse pas un fournisseur 402 configuré.
- Surveille `stats.embeddingHealth` et les étapes dégradées `EMBEDDINGS` : zéro vecteur nul attendu avec le moteur local.

## Étape 6 — Un seul run Radar

Seulement quand les étapes 0 à 4 sont validées.

```
EMBEDDING_BACKEND=local
NOMOSX_THESIS_PROMPT_CONTRACT=1 NOMOSX_THESIS_INLINE_GATE=1 NOMOSX_THESIS_PREMORTEM=1
NOMOSX_THESIS_VERDICT_REPAIR=1 NOMOSX_EARLY_ADHERENCE_ABORT=1 NOMOSX_QUALITY_LOOP_VETO_GUARD=1
# laissés par défaut : jury (on), recherche des prévisionnistes (on), calibration par domaine (on)
node --env-file=../.env.local --import tsx scripts/test-funnel.ts breaking
```

Compte rendu attendu :
- notes publiées, retenues et refusées, avec le motif exact de chaque retenue ;
- résultat de la règle de valeur d'information (contested, diverges_from_market, tail_risk ou consensus_restatement) ;
- écart avec le marché ;
- éléments manquants du contrôle de structure ;
- verdict du jury par critère ;
- recherches des prévisionnistes ;
- santé des embeddings ;
- coût et durée.
