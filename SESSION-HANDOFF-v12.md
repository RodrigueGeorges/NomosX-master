# Passation session 2026-12-15 — état v12, calibration jury, points ouverts

## Contexte
Validation NomosX P0. PR #59 (Lot A) **fusionnée sur main à 13:29 UTC**. Branche de travail active : `wip/session-2026-12-13` dans le worktree `nx-withdraw-wt` (contient le recâblage v12, pas encore sur main).

## Ce qui est FAIT et vérifié
1. **PRs fusionnées** : #56 (reranker), #58 (build fix), #54 (retrait 21 notes), #59 (Lot A : matrice capacités + jury mono-critère + indépendance jurés + tier local + fix provider-health). CI verte, 1195/1195 tests.
2. **Sécurité PAT bouclée** : nouveau token en keyring gh (scopes trop larges — régénérer restreint repo+workflow), `~/.git-credentials` supprimé, ancien token exposé 401 (mort), historique git propre.
3. **Recâblage v12 sur la branche** (commits `54d5d54`, `e96647b`, `47d9794`, tsc propre) :
   - Analyste : `deepseek-flash` en direct (clé valide, crédits rechargés — sonde `{"ok":true}`). **DeepSeek produit ~200 tokens de reasoning_content même en jsonMode → max_tokens doit être généreux partout où il sert.**
   - final_judge : Kimi K3.1 Pro par config explicite + garde-fou runtime dans l'orchestrateur (jamais la famille de l'analyste).
   - Jury 4 sièges par specs endpoint/modèle : `z-ai/glm-5.3-flash` (endpoint glm direct), `nvidia/nemotron-3-ultra-550b-a55b`, `qwen/qwen4-35b-a3b` (disableThinking), `minimaxai/minimax-m3.1-flash` — les trois derniers via NIM/freepool. Résolution de famille au niveau modèle (sinon dédup les effondrait). Quorum/seuils inchangés.
   - **`.env.local` corrigé : `LLM_PRE_SUSPENDED=openai,anthropic`** (kimi/deepseek étaient encore suspendus — le recâblage n'aurait jamais appelé l'analyste ni le juge final). Anthropic reste dans la matrice mais jamais appelé.
   - Mono-juge `maxTokens` 220 → 2000 (les reasoning models brûlaient le budget en thinking avant le YES/NO).
   - Test d'indépendance étendu : 13/13 — couvre seating, failover vers famille productrice exclu, quorum cassé → `jury_unavailable`, garde final_judge.
   - `delphiMeta` persisté dans `stats.delphi` (mesure pure, pas de branchement). Delphi atteignable SEULEMENT si swarm election absent (OT-6) + scenarios ≥2 + sources ≥5.
   - Driver v12 : `scripts/v12-run.ts` — vérifie `NOMOSX_HOLD_PUBLICATION=1`, lance les 2 sujets v11 séquentiellement, affiche digest (trust, cost, delphi, clés jury/gate).
   - `NOMOSX_HOLD_PUBLICATION=1`, `NOMOSX_ALLOW_MODERATE_PUBLISH=0` confirmés dans `.env.local`.
4. **Sondes live (2026-12-15)** : DeepSeek ✅, Moonshot kimi-k3.1-pro ✅, z.ai glm-5.3 ✅, OpenRouter ✅. NIM catalogue réel : pas de qwen3.5/deepseek/minimax-m2.5 — substitutions confirmées par l'utilisateur.
5. **Reranker chaud** sur 127.0.0.1:8090, ollama opérationnel, NLI/MiniCheck/Docling actifs.

## EN COURS — calibration jury (LE GATE avant v12)
- Jeu : `data/calibration/jury-v1.jsonl` (6 cas × 8 critères, vérité terrain par construction). **v2 corrigé** — la note clean satisfait réellement les 6 required_elements (v1 avait des labels faux : glm avait raison de dire NO).
- Harnais : `scripts/calibrate-jury.mjs` — parallélisé, logs séparés `calib-nemo.txt`, `calib-qwen.txt`, `calib-minimax.txt` en cours d'exécution.
- **Résultat glm-5.3 déjà acquis : 63% total** — falsifiable_thesis 100%, scenario_probability 83%, counter_evidence 83%, decision_ready 83%, required_elements 67%, conclusions_bounded 40%, ranked_sources 17%, format_style 20%.
- **Biais de mesure connu** : le jeu n'inclut pas de bibliographie, donc ranked_sources/format_style sont défavorables à tous également — comparaison inter-jurés valide, absolu sous-estimé.
- Règle utilisateur : **si Qwen4-35B est >10 points sous la médiane, il ne sert qu'à départager** (tiebreak only — implémenter dans `selectJurySeats` / la dédup).
- Résultats attendus dans `data/calibration/jury-v1.results.json` + les 3 logs. Durée ~15-25 min.

## TODO immédiat (dans l'ordre)
1. Attendre les 3 calibrations, consolider, rapporter exactitude par critère. Appliquer la règle Qwen si nécessaire.
2. Lancer v12 : `npx tsx --env-file=.env.local scripts/v12-run.ts` — PRÉVÉRIFIER : glm-5.3-flash existe-t-il sur l'endpoint z.ai direct avec la clé GLM_API_KEY (juré 1) — la sonde glm a validé `glm-5.3` (direct) mais le siège jury utilise le modèle `glm-5.3-flash` via endpoint 'glm' : vérifier ce slug exact.
3. Rapport v12 exigé : modèle réellement servi par rôle, coût, trust vs v11 (55), veto plafonnant, effet NLI/MiniCheck/Docling sur unsupported claims, clé delphi dans stats.
4. Décider merge de la branche recâblage vers main (après v12 probant).
5. **13 janvier** : vérifier résolution sentinelles 30j + rapport score de Brier (les sentinelles v11 expirent 2027-01-13 — vérifier le mécanisme de résolution existe, sinon le construire).
6. Décision utilisateur en attente : levée HOLD_PUBLICATION.

## Pièges connus
- glm-5.3-thinking brûle le budget en jsonMode : GLM_JSON reste sur glm-5.2 (mesure du 28/11). Ne pas "corriger" ça.
- freepool avec plancher local keyless est TOUJOURS assis — les anciens tests qui pinnent l'indisponibilité totale sont obsolètes par design.
- La matrice de capacités est inconditionnelle — les tests doivent fournir des clés factices.
- Delphi avalé par catch non-bloquant — absence de stats.delphi = pas exécuté (ou scenarios/sources insuffisants), vérifier stats.swarmElection pour comprendre.
- `git push` depuis le worktree nx-withdraw-wt — la branche wip y est checkée out.

## Fichiers clés modifiés sur la branche
`lib/agent/binary-criteria-judge.ts` (seats par endpoint, budget, famille-modèle), `lib/llm/unified-llm.ts` (TASK_ASSIGNMENT, forceEndpoint/forceModel/disableThinking), `lib/agent/inquiry-orchestrator.ts` (garde final judge), `lib/agent/editorial-arbiter.ts` + `editorial-types.ts` + `pipeline-steps/arbiter-foresight.ts` (delphiMeta), `__tests__/lib/agent/jury-quorum.test.ts` (13 tests), `__tests__/lib/llm/model-routing.test.ts` (10 tests).

---

## MISE À JOUR 2 — calibration health-check (session 2)

### Corrections appliquées par l'utilisateur
- jury-v1 = contrôle de santé, PAS classement. Règle Qwen (médiane) annulée.
- `ranked_sources` + `format_style` exclus de la mesure (pas de bibliographie dans le jeu).
- Critères de passage : réponses parsées + pas de vote uniforme. Rapport : matrice de confusion + taux de faux OUI.
- Calibration porte sur `glm-5.3-flash` (le siège réel — slug vérifié live sur z.ai ✅).
- HOLD levée exige : v12 probant + faux OUI ≤ 5% sur jury-v2 + deux runs propres consécutifs.

### Deux vrais bugs production trouvés PAR la calibration (fixés, poussés)
1. `JUDGE_SYSTEM` multi-critères imposait du JSON — qwen répondait `{"criteria":...}` au lieu de YES/NO → system prompt mono dédié `JUDGE_SYSTEM_MONO`.
2. Parser `\b` perdait `YESThe note…` (qwen colle la justification sans espace) → regex `(?![a-z])`, avec salvage équivalent dans l'analyse.

### Résultats partiels (jeu v1 corrigé, hors critères exclus)
- GLM-5.3-flash : PASS — parse 97%, fp=1/5 (faux OUI 20% sur 5 défauts — échantillon trop petit pour conclure, jury-v2 tranchera), tn=4
- QWEN4-35b-nothink : PASS — parse 58% dont erreurs surtout 429 NIM (infra transitoire, pas le juré), fp=0/3
- NEMOTRON/MINIMAX : voir analyse finale `node scripts/analyze-calibration.mjs`

### jury-v2 — SPECIFICATION (à construire — la priorité post-v12)
Objectif : ≥30 cas/critère, évalués à l'aveugle sur texte complet, incluant les 21 notes RETRACTED comme négatifs réels. C'est le jeu de référence pour la levée du HOLD (faux OUI ≤ 5%).
1. Extraction négatifs réels : `prisma.thinkTankPublication.findMany({ where: { status: 'RETRACTED' } })` — champ `html` complet, pas de champ `question` (la requête précédente échouait pour ça). Le statut exact est `RETRACTED` (enum: PUBLISHED, HELD, SILENT, CORRECTED, RETRACTED).
2. Positifs : notes PUBLISHED à trust élevé — mais attention, peu/none existent en base (vérifier ; sinon construire positives synthétiques complètes comme jury-v1).
3. Positifs dégradés programmatiquement : pour chaque critère, transformations mécaniques (retirer citations, remplacer chiffres par vague, stripper counter-evidence, etc.) — générateur reproductible, pas de cas écrits à la main un par un.
4. Bibliographie incluse cette fois → ranked_sources + format_style redeviennent mesurables.
5. Aveugle : les jurés ne savent pas quels cas sont réels/synthétiques (déjà vrai — ils ne voient que le texte).
6. Étendre `scripts/calibrate-jury.mjs` pour lire `jury-v2.jsonl` (même format) + `analyze-calibration.mjs` pour le seuil 5%.

### Sentinelles — mécanisme VÉRIFIÉ
`resolveDuePredictions(5)` câblé dans `lib/worker/durable-worker.ts:425`, `generateCalibrationReport` calcule Brier (`bestShrinkFactor` dans prediction-tracker.ts) et alimente l'analyste. Tests existants : foresight-integrity, swarm-integrity. **Action requise le 13 janvier** : s'assurer que le durable-worker tourne ce jour-là (les sentinelles v11 expirent 2027-01-13), puis extraire le rapport : `generateCalibrationReport()` → Brier. Rien à construire, juste à opérer.

### v12
Driver prêt : `npx tsx --env-file=.env.local scripts/v12-run.ts` (~40+ min/sujet). Le rapport exigé : modèle servi/rôle, coût, trust vs 55, veto, effet NLI/MiniCheck/Docling, clé delphi dans stats. Le digest du driver sort trust/cost/delphi ; le détail modèle-par-rôle est dans les logs LLM (`monitor-status.json` / langfuse).
