# DEBRIEF COMPLET — NomosX Session 2026-12-13
## Document de transfert pour continuité du travail

---

## 1. CONTEXTE PROJET

**NomosX** = think-tank autonome agentique. Pipeline : radar de sujets → question-gate → preflight → scout (60+ providers académiques) → rank → reader → analyst multi-pass → elenchus/critic → devil's advocate → binary criteria judge (jury cross-famille) → publication gate → note publiée.

**Repo de travail** : `C:\Users\DELL\Desktop\NomosX-master\nx-withdraw-wt` (working tree, toutes les modifs non commitées y sont)
**Corpus local** : index nomosx ~1,5M sources académiques (OpenAlex moissonné jusqu'à déc 2026), embeddings nemotron locaux.
**Vérité terrain** : aujourd'hui = 2026-12-13. Modèles cités (claude-opus-5, glm-5.3, kimi-k3.1-pro) sont les modèles réels configurés.

---

## 2. HISTORIQUE DES RUNS MESURÉS

| Run | Résultat | Enseignement |
|---|---|---|
| v3-v6 | boucles mortes question-gate, jamais de verdict | sujets mouraient AVANT le pipeline |
| **v7** | **trust=81 quality=66** — run le plus profond jamais atteint | preuve de puissance : la chaîne PEUT produire de l'excellence (sujet économie défense, couvert par RePEc) |
| v8 | trust=50 quality=63 HELD, 67min/$3.53 | sujet journalistique (fait divers Nîmes) entré par erreur — critic reject score=24 justifié |
| **v9** | HELD mais DA opus verdict=PUBLISH, 28min | desk review parfait (sujet 100% académique), jury mort par crédits |

**Logs** : `logs/radar-p0v7..v9-*.log`. v9 = `radar-p0v9-2026-12-13T22-38-26.log`

---

## 3. LE PROBLÈME CENTRAL NON RÉSOLU — LE JURY

**Le jury binaire n'a JAMAIS réellement statué.** Chaque verdict HOLD était une exécution mathématique, pas un jugement :

```js
passed = votes.length >= 2 && yes * 2 > votes.length
```

Un critère passe seulement si ≥2 jurés votent. Jury dégradé à 1/3 → 0/8 automatique quelle que soit la note.

**CAUSE RACINE DÉCOUVERTE en v9 — FINANCIÈRE, pas technique** :
```
fact_check: 400 invalid_request_error: "Your credit balance is too low"
```
La clé **Anthropic est à sec de crédits**. Le juré anthropic (claude-sonnet-5-5 via task fact_check) est mort. Le freepool (pool de fallback) est vide aussi → quorum impossible.

**Fix déjà appliqués mais insuffisants seuls** :
- maxTokens jury 1200→4000 (la troncature JSON était réelle mais secondaire)
- self-heal : re-test des jurés défaillants (mais ne peut pas ressusciter un juré sans crédits)

**ACTION REQUISE** : recharger crédits Anthropic OU recâbler le jury sur familles vivantes (glm + kimi = 2 familles seulement actuellement).

---

## 4. TOUT CE QUI A ÉTÉ CORRIGÉ CETTE SESSION (tsc propre, dans le working tree)

### LLM fleet (`lib/llm/unified-llm.ts`)
- final_judge/elenchus/stress_test/critique → claude-opus-5
- fact_check/citation_verification → claude-sonnet-5-5
- editor_in_chief/analyst_brief → kimi-k3.1-pro
- strategic_analyst/harvard_council/auto_revision/arbiter → glm-5.3
- utilities → glm-4.5-air
- `LLM_PRE_SUSPENDED=google,openai` (anthropic NON suspendu mais à sec de crédits)

### Question-gate (`lib/agent/question-verifiers.ts`)
- generation glm-5.3, verifier indépendant sonnet-5-5, base-rate kimi-pro
- feedback de reformulation avec fenêtre d'horizon calculée injectée
- VALIDÉ en v9 : reformulation stale_horizon réparée au lieu d'abandonnée

### Desk review épistémique — NOUVEAU, la pièce maîtresse
- `lib/agent/evidence-gatherer.ts` : classification épistémique de chaque pool (academic/institutional/news/web) exposée dans `epistemic{}`
- `lib/agent/think-tank-dispatcher.ts` : gate AVANT pipeline — académique ≥5 sources OU ratio ≥25% + semantic ≥50%, sinon rejet `journalistic/thin subject`. Opt-out `NOMOSX_DESK_REVIEW=0`
- VALIDÉ en v9 : sujet israélien academic=68 ratio=100% passé, correctement
- JUSTIFICATION : paire v7/v8 — v7 succès (sujet académique), v8 échec (sujet presse). La fitness sujet×corpus est prévisible À L'ENTRÉE

### Infrastructure HTTP
- OpenAlex : recence corpus-first 120j (`from_publication_date`) — le corpus local sert le reste
- TTL épuisement crédits aligné minuit UTC (reset réel) +5min slack
- Circuit breaker cooldown cappé 30min (était 24h intra-run)
- Cache contenu immuable 24h pour openalex/crossref/s2/core/unpaywall/arxiv
- Breaker sémantique : streak 3 réponses dégradées = panne comptée
- Budgets .env.local : HTTP_BUDGET_OPENALEX=2400, S2=900, CROSSREF=900, DEFAULT=800
- EuropePMC exclu pour requêtes non-biomédicales

### Salvage publishable-core (`lib/agent/publishable-core.ts` + inquiry-orchestrator)
- Mode MESURE actif : opus extrait le noyau publiable si échec, enregistré dans stats.publishableCore
- Digest recâblé sur les bons champs : ReadingResultV3 porte claims[]/results[]/keyContributions[] (PAS title/abstract)
- `NOMOSX_ALLOW_MODERATE_PUBLISH=1` actif dans .env.local
- PHILOSOPHIE : calibrage des claims à l'évidence au lieu du HOLD binaire — pas encore promu en mode actif (rewrite+rebind) — attendre validation des verdicts mesurés

### Watchdog (`scripts/run-watchdog.cjs`)
- Scanne toutes les 5min les PipelineRun stuck `running` >10min, redispatche détaché
- Checkpoints durables (12h) servent les étapes complétées — reprise à chaud
- Max 2 revives/run, cooldown 1h. Charge .env.local correctement (fix appliqué)
- LIMITES NON VALIDÉES : stabilité durableKey entre relances non vérifiée ; jamais testé en crash réel

### Monitoring
- Console http://127.0.0.1:8471/monitor.html — collector suit le log courant automatiquement

---

## 5. CE QUE V9 A PROUVÉ POSITIVEMENT

1. **Desk review discrimine correctement** (100% académique sélectionné vs journaliste refusé)
2. **Devil's advocate opus fait du vrai travail** : verdict PUBLISH, 7/7 objections examinées, 6 downgradées après vérification — pas du théâtre
3. **Chaîne rapide** : 28min (vs 67 pour v8) — fluidifiée
4. **Zéro timeout index** — retrieval solide
5. **semantic=35% variable** — l'instrument n'est pas mort, juste quantifié/bruité (échantillon 20 titres, compte LLM global)

---

## 6. ANOMALIES OUVERTES NON RÉSOLUES

1. **280 appels editor_in_chief sur glm-4.5-air dans v8** — boucle suspecte. EiC devrait être kimi-pro. Non investigué. Coût trivial mais symptôme d'une machine qui tourne en rond.
2. **Self-heal jury ne semble pas avoir tiré en v9** (0 occurrence dans log) — à vérifier
3. **Semantic checker** : compte global LLM sur 20 titres — la littérature LLM-as-judge recommande décomposition mono-item. Correctif documenté non appliqué.

---

## 7. PROCHAINES ACTIONS PRIORITAIRES (ordre)

1. **Résoudre le jury** — recharger Anthropic OU recâbler 3e famille vivante. SANS ÇA aucune note ne peut publier, c'est LE blocage unique restant
2. Vérifier pourquoi freepool vide (quel provider devrait le servir ?)
3. Investiguer boucle 280× EiC
4. Décomposition mono-critère du binary judge (Branch-Solve-Merge pattern) — fiabilité + fin troncature structurelle
5. Après 10-15 runs instrumentés : régression trust ~ academicRatio — validation du prédicteur de publishabilité ex-ante
6. Promouvoir salvage de mesure → actif si verdicts opus s'avèrent solides
7. Chantiers structurels documentés : vérification factuelle inter-étages (CHARM), migration Temporal (squelette lib/temporal/ existe, jamais câblé), expansion corpus volume dédié, distillation verifier maison

### Dettes transversales
- Mot de passe Neon à rotation (collé en clair dans une session passée)
- PRs #54, #56 ouvertes en attente décision utilisateur
- Script sync Neon (Option C) non écrit

---

## 8. COMMANDES UTILES

```bash
cd C:\Users\DELL\Desktop\NomosX-master\nx-withdraw-wt
# lancer un run radar
nohup npx tsx scripts/test-funnel.ts > logs/radar-XXX.log 2>&1 &
# typecheck
node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
# tests
node node_modules/jest/bin/jest.js __tests__/lib/agent --runInBand
# watchdog
node scripts/run-watchdog.cjs
```

## 9. ÉTAT D'ESPRIT — ce que l'utilisateur attend

- Exigeant sur la PROACTIVITÉ : analyser les runs AVANT qu'il ne demande, anticiper les pannes
- Refuse les réponses « ça avance » creuses — veut données mesurées, falsification honnête des hypothèses
- A validé la direction : ne PAS simplifier le pipeli
