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

---

## MISE À JOUR 3 — session 2 : déconcentration NIM, v12 relancé, jury-v2 en construction

### Fait et poussé (commits jusqu'à 5aaf4cc+)
1. **v12 premier lancement MORT** : `memory allocation failed` — machine 7,6 Go RAM. Relancé avec `NODE_OPTIONS=--max-old-space-size=3072`. **Le driver ne doit JAMAIS tourner sans ce plafond sur cette machine.**
2. **Déconcentration NIM** : nemotron siège via OpenRouter (`nvidia/nemotron-3-ultra-550b-a55b:free`, slug probé). Max 2 sièges/hôte. Test d'invariant ajouté (16/16 passent).
3. **Rate limiter** : intervalle min entre appels même endpoint (nvidia 2s, autres 400ms) + retry 429 espacés à 20s×tentative (fenêtres RPM). 429 persistante → juror_unavailable, jamais NO (déjà structurel : critères érodés exclus du vote).
4. **forceModel honoré sur providers directs** — sinon le siège glm servait silencieusement glm-5.2 au lieu du glm-5.3-flash calibré.
5. **Health check final 4/4 PASS** sur le nouveau câblage : nemotron-or parse **100% zéro 429** (réusite totale de la déconcentration), glm 97%, qwen/minimax non-uniformes (erreurs = 429 infra).
6. **v12 tourne** (lancé ~00:15 UTC 2026-12-18) : dense=8 embeddings réparés confirmés, kimi-k3.1-pro servi en editor_in_chief. Attention : `nemotron-local` absent d'ollama (HTTP 400) — fallback cloud sert les embeddings. Jury pas encore déclenché à ce stade du run.

### jury-v2 — état de construction
- Extraction : 21/21 notes + 86 quality checks ✅ (`scripts/extract-jury-v2-negatives.mjs`)
- Étiquetage conservateur : `scripts/label-jury-v2-negatives.mjs` — détecteurs déterministes à vocabulaire élargi (les notes anciennes utilisent Controversies/Recommendations, pas les sections mono-critères). ranked_sources correctement NON-défectueux partout (citations [n]+href riches). Distribution : scenario_probability 16, counter_evidence 14, decision_ready 13, required_elements 12, conclusions_bounded 1.
- **Les quality checks persistés ne portent PAS de défaut par critère** (gate-level only) — les étiquettes viennent de détecteurs reproductibles, documenté comme hypothèse à valider par l'utilisateur.
- Génération positives : kimi-k3.1-pro direct (moonshot). Pièges résolus : temperature=1 obligatoire, max_tokens 16000 (reasoning brûle le budget).
- **VALIDATION REQUISE après assemblage** : les détecteurs ne doivent tirer sur AUCUN positif synthétique — sinon recalibrer avant de faire confiance aux négatifs.
- Calibration v2 : ~600+ paires cas×critère par juré = plusieurs heures, surtout en contention NIM avec v12. **Séquencement recommandé : lancer APRÈS la fin de v12**, 4 jurés en parallèle : `node scripts/calibrate-jury.mjs --juror X --set v2`.
- Analyse : `node scripts/analyze-jury-v2.mjs` — faux OUI par critère avec IC Wilson, seuil ≤5% borne sup.

### 13 janvier — vérifié
- Veille machine : **désactivée** (timeout 0 AC+DC) ✅
- Worker : 4 processus durable-worker actifs MAIS rien ne redémarre en cas de crash — vérification manuelle requise ce jour-là, puis `resolveDuePredictions` tourne dans la boucle.

### Conditions de levée HOLD (rappel utilisateur)
v12 probant + faux OUI ≤ 5% sur jury-v2 + deux runs propres consécutifs.

### MISE À JOUR 3b — validation croisée jury-v2
- Positif #0 structurellement parfait (8/8 sections, 12 refs SRC, bibliographie) — les détecteurs ne tirent sur RIEN ✓
- 8/8 dégradeurs opérationnels après fix du regex falsifiable_thesis (le format généré n'utilise pas `<strong>`)
- Génération lente (kimi raisonne longtemps) mais résiliente (écriture incrémentale + reprise + erreurs réseau non fatales)
- v12 à 00:50 UTC : analyste pass 3/3, trust propagation 0.77 préliminaire, jury pas encore déclenché
- Coût v12 : le digest final donnera le chiffre exact — ne pas additionner les $ du log (double-comptes)
- **Séquence** : fin v12 → rapport → lancer calibration jury-v2 (4 jurés parallèles, plusieurs heures) → analyze-jury-v2.mjs → verdict ≤5%
