# Devin — Lot P0 « Intégrité des sources » (2026-12-09)

Contexte : le calibrage aveugle Kimi a montré que les notes publiées citent des sources hors sujet (lactate-lactylation, dynamitage de roche, lombalgie, eaux usées pour une thèse sur les sanctions ; COP29 Azerbaïdjan cité pour des affirmations qu'il ne soutient pas ; prix actuels du pétrole attribués à un article de 2009). Le juge a raison. Le run B reste suspendu jusqu'à la fin de ce lot.

Règles inchangées : aucun seuil de porte ou de gate assoupli (ce lot ne fait que les durcir), une note publiée n'est jamais modifiée, branche + PR, aucun secret dans le dépôt, aucune source sous licence non commerciale, aucun modèle sous licence non commerciale.

## Diagnostic (lecture du code sur origin/main)

Le défaut n'est pas un point unique : chaque couche laisse passer, et toutes échouent en mode ouvert.

1. **Aucun reranker réel.** `lib/agent/cohere-reranker.ts` : Cohere est mort (402), donc repli silencieux sur `rerankLocally` (score lexical). Il n'y a pas de cross-encoder dans la chaîne.
2. **Filtre de pertinence LLM troué** (`pipeline-steps/rank-enrichment.ts` l. 254-355, `pipeline-steps/relevance-screen.ts`) :
   - il ne tourne que si `topSources.length > 25` : les petits corpus ne sont jamais filtrés ;
   - il ne note que les 60 premières sources (50 pour le filtre tardif) : le reste passe sans être noté ;
   - un index absent du JSON (sortie tronquée, modèle gratuit capricieux) passe ;
   - en cas d'erreur ou de JSON vide, il renvoie `null` et **aucune source n'est retirée** (mode ouvert assumé dans le commentaire) ;
   - les sources « tangentielles » (score 1) restent tant qu'il y a moins de 8 sources centrales ;
   - la tâche `topic_classification` est routée vers les modèles les moins chers ; il ne voit que le titre et 160 caractères du résumé.
3. **Plafond de corpus** (`pipeline-v2.ts`, CORPUS CAP) : une source unique de son fournisseur est protégée de la coupe, **quelle que soit sa pertinence**. Une source Tavily ou UNEP isolée et hors sujet survit donc toujours.
4. **Garde-fou thématique des citations** (`pipeline-steps/citation-grounding.ts` l. 168-220) : un seul mot commun avec la question suffit à sauver une citation (`break` au premier mot commun), et la regex `[^a-z0-9]` détruit les accents (une question en français est mal découpée). Il compare à la question, pas à l'affirmation citée.
5. **NLI dégradée silencieusement** (`lib/agent/nli-engine.ts`) : si le modèle DeBERTa ne se charge pas en 15 s, repli sur une « NLI » par embeddings puis lexicale. En repli, un verdict `neutral` de confiance ≤ 0,55 devient `partial`, et `partial` n'est pas retiré. En plus, DeBERTa-v3 MNLI tronque à 512 tokens une prémisse de 4 000 à 5 000 caractères.
6. **Sauvetage SAFE** (`claim-grounding.ts` l. 760-800) : une affirmation non soutenue par sa source, mais confirmée par une recherche web en direct, passe à `supported` **en gardant la citation d'origine**. C'est exactement « prix actuels du pétrole attribués à un article de 2009 ».
7. **Réparation des citations** (`citation-repair.ts`, `backfillCitationsFromAnalysis`) : elle réinjecte des `[SRC-N]` après coup. Choisir la citation après avoir écrit l'affirmation produit un accord par construction (post-rationalisation).
8. **MiniCheck facultatif** (`NOMOSX_MINICHECK=1`) : désactivé par défaut, 12 paires au maximum, et le gate tolère jusqu'à 40 % d'affirmations non soutenues.

## Étape 0 — Autopsie (déterministe, avant tout code)

Pour chacune des notes publiées (au minimum les 3 du calibrage), lis `pipelineRun.steps` et rapporte :
- `relevanceScreen` : présent ? (`screened`, `dropped`, `coreCount`) ; absent = filtre jamais exécuté ou en échec ;
- la taille de `topSources` avant et après CORPUS CAP, et `protectedSingleton` ;
- `citationRepair` (backfilled, injected) ;
- grounding : source NLI réellement utilisée (local-nli ou repli), et nombre de `partial` ;
- les sauvetages SAFE ;
- `topicalCitationGuard` ;
- `minicheckPublished` : présent ou absent.

Ensuite, pour chaque source hors sujet citée, indique la couche par laquelle elle est passée. Livrable : un tableau dans `docs/source-integrity-autopsy.md`. Il valide ou corrige le diagnostic ci-dessus avant les étapes suivantes.

## Étape 1 — Reranker cross-encoder réel (remplace Cohere)

- **Modèle principal :** `BAAI/bge-reranker-v2-m3` (Apache-2.0, 0,6B, multilingue, tourne sur CPU). Sers-le depuis le service Python existant (`services/embed/server.py`, nouvel endpoint `/rerank`), en ONNX ou fp16, par lots.
- **Palier GPU, quand il y en aura un :** `nvidia/llama-nemotron-rerank-1b-v2` (licence NVIDIA Open Model, usage commercial autorisé, multilingue dont le français, contexte de 8 192 tokens). On ne s'appuie pas sur l'API d'essai NIM en production.
- **Entrée :** la paire (question de recherche, ou sous-question de la branche du plan ; titre + résumé complet, jusqu'à 512 tokens).
- **Couverture :** **toutes** les sources candidates sont notées. Supprime la condition `> 25` et les plafonds à 60 et à 50.
- **Seuil calibré par prédiction conforme (split-conformal), pas un seuil fixe.** Les scores bruts des rerankers ne sont pas calibrés et varient d'une question à l'autre (arXiv 2609.15578, « The Magnitude Mirage »). Méthode (arXiv 2511.17908) : sur le jeu étiqueté de l'étape 5, non-conformité = 1 − score ; seuil = la ⌈(n+1)(1−α)⌉-ième plus petite valeur parmi les n sources pertinentes ; α = 0,10 au départ. Garantie : une source pertinente est conservée avec une probabilité ≥ 1−α. Découpage par sujet disjoint (pas de fuite entre calibrage et test). Plus de « 55 % du meilleur score ».
- **Le filtre LLM reste**, en second avis sur la zone grise seulement (scores proches du seuil). Il voit 600 caractères de résumé et passe sur le modèle payant `editor_in_chief`.
- **Mode fermé :** si le reranker est indisponible et que le filtre LLM échoue, le run se termine en refus (`insufficient_evidence`), sans publication. Tout index manquant dans le JSON du filtre LLM vaut « non retenu ».
- **Sources tangentielles :** une source notée 1 n'entre jamais dans l'ensemble citable. Elle peut servir de contexte au lecteur, mais n'est jamais citée.
- **CORPUS CAP :** la protection d'une source unique de son fournisseur ne s'applique qu'aux sources au-dessus du seuil de pertinence.

## Étape 2 — Citations par extrait (on ne cite que ce qu'on peut montrer)

Pars de l'existant, ne le duplique pas : `lib/agent/claim-passage-contract.ts` (contrat lexical v1, et `refineClaimPassageWithNLI` désactivé par défaut derrière `NOMOSX_CLAIM_PASSAGE_NLI`). Aujourd'hui il ne contrôle que les liens `present_fact`, et le seuil « weak » (0,08–0,20) conserve la citation. L'extrait verbatim remplace l'appariement lexical par une preuve vérifiable.

- L'analyste doit fournir, pour chaque `[SRC-N]`, un **extrait verbatim** (1 à 3 phrases) tiré de la lecture de cette source (`readings[].extractedText`, ou le résumé si pas de texte intégral). Ajoute le champ au schéma JSON de l'analyste.
- **Contrôle déterministe :** l'extrait doit se retrouver dans le texte de la source (texte normalisé, similarité ≥ 0,9). Sans extrait ou extrait introuvable, la citation est retirée et l'affirmation devient non citée : elle est supprimée ou nuancée par le filtre existant.
- `backfillCitationsFromAnalysis` ne réinjecte une citation que si l'analyse fournit un extrait valide. Aucune injection sans extrait.
- **SAFE :** si la recherche web confirme une affirmation que sa source ne soutient pas, remplace la citation par la source web (ajoutée à la bibliographie, avec sa date et son URL), ou retire la citation. Ne garde **jamais** la citation d'origine.
- **Garde-fou thématique :** tokenisation Unicode (`\p{L}`), au moins 2 mots discriminants communs, et comparaison avec la phrase citée, pas seulement avec la question. Mieux : réutilise le score du reranker (paire affirmation, source) sous le seuil, ce qui retire la citation.

## Étape 3 — Vérification affirmation-extrait (en mode fermé)

Modèle de référence : **citation-guard** (arXiv 2607.20527, code MIT : github.com/GooTec/citation-guard, tag v0.2.0, tourne sur CPU). Lis le code avant d'écrire le nôtre. Leur constat clé : sur la paire (affirmation, passage cité), DeBERTa-NLI (ROC-AUC 0,90) vaut AttrScore-3B (0,88) et GPT-4o (0,87). Notre problème n'est donc pas le modèle, c'est l'entrée (prémisse tronquée, repli silencieux).

Pipeline en trois temps pour chaque phrase citée :
1. **Vérifier** l'affirmation contre l'extrait cité.
2. **Réattribuer** si non soutenue : BM25 (CPU) propose un autre passage parmi les sources déjà retenues, le vérificateur le revérifie, et seulement alors la citation est déplacée. Le texte de l'affirmation ne change pas. (Rappel@1 de BM25 : 0,69 dans leur étude.)
3. **Sinon, retirer** : chez eux la citation est signalée à un humain ; chez nous, pas de relecture humaine, donc l'affirmation est supprimée ou nuancée, et le gate compte la perte.

- Le seuil de verdict est calibré par split-conformal sur les citations **non soutenues** (taux de détection garanti ≥ 1−α, α = 0,10). Attention : un seuil calibré sur des distracteurs faciles ne détecte que 37 % des négatifs difficiles. Calibre sur ~200 négatifs **tirés de notre propre système** : les citations fautives des notes publiées (autopsie de l'étape 0) en sont la première source.
- Mesure aussi le taux de faux rejets : les vérificateurs stricts rejettent à tort de bonnes citations, c'est leur défaut principal (arXiv 2607.08700).
- La NLI compare l'affirmation à **l'extrait** (prémisse courte, donc sans troncature), et non à 4 000 caractères tronqués.
- **Vérificateur :** MiniCheck. `lytang/MiniCheck-Flan-T5-Large` (0,8B, sur CPU) par défaut ; `Bespoke-MiniCheck-7B` si un GPU est disponible. **Vérifie d'abord la licence de chaque checkpoint** (une licence non commerciale l'exclut ; dans ce cas, garde DeBERTa-v3-large NLI appliqué à l'extrait).
- `NOMOSX_MINICHECK=1` par défaut, sur **toutes** les affirmations citées (traitées par lots, sans plafond à 12).
- **Mode fermé :** si le verdict vient d'un repli (embeddings ou lexical), le grounding est considéré comme non effectué et le gate bloque. Le repli ne peut jamais produire `partial`.
- **Durcissement du gate :** 0 affirmation chiffrée non soutenue ; au plus 10 % d'affirmations citées non soutenues (contre 40 % aujourd'hui) ; aucune citation sans extrait valide.

## Étape 4 — Qualité par fournisseur

Ajoute à `provider-value` la précision par fournisseur : part de ses sources retenues par le reranker et part de ses citations validées par MiniCheck. Un fournisseur sous 30 % de précision sur 3 runs passe en mode « contexte seulement » (lu, jamais cité), et l'information est consignée. Tavily, Semantic Scholar et UNEP sont les premiers suspects selon l'autopsie.

## Étape 5 — Jeu d'évaluation et tests de régression

- **Fixtures de régression :** les 3 notes du calibrage. Pour la question « sanctions/patronage », les sources lactate-lactylation, dynamitage de roche, lombalgie et eaux usées doivent être exclues de l'ensemble citable ; même chose pour COP29 dans « Transactional Summitry » et pour l'article de 2009 cité sur les prix actuels du pétrole.
- **Jeu étiqueté :** 300 paires (question, source) tirées des runs passés, étiquetées par Claude et Kimi à l'aveugle. Seules les paires où les deux sont d'accord sont gardées, et les désaccords sont listés à part. Le seuil du reranker est calibré dessus. Objectifs : précision ≥ 0,95 sur l'ensemble citable, rappel ≥ 0,80, à rapporter.
- **Tests unitaires :** filtre en mode fermé, index manquant qui vaut « non retenu », protection d'une source unique conditionnée à la pertinence, contrôle des extraits (y compris avec des accents), SAFE qui ne garde jamais la citation d'origine, repli NLI qui bloque le gate.

## Étape 6 — Recalibrage Kimi, puis run B

Un juge par dimension, pas un juge unique : la pertinence de la source et le soutien factuel sont deux questions distinctes, et aucun modèle ne domine les deux (arXiv 2607.08700). Sépare-les dans la grille de Kimi, et rapporte les faux positifs et faux rejets de chacune, pas seulement un score global.

- Calibrage aveugle sur des notes **certifiées propres** : 2 notes produites par la nouvelle chaîne en mode sans publication, et dont chaque citation est validée par extrait et par MiniCheck. Plus 2 versions dégradées. Critère : les 2 dégradées sont rejetées pour le bon motif, et au moins 1 des 2 propres passe.
- Ensuite seulement, le run B hybride : `maxPublications=1`, plafond de 5 $, même rapport qu'avant, plus les métriques des étapes 1 à 4.

## Rapport attendu

L'autopsie (étape 0), puis pour chaque étape : les fichiers modifiés, les tests (nombre de tests qui passent, en suite complète), la précision et le rappel du reranker sur le jeu étiqueté, la latence CPU par lot de 50 sources, la licence de chaque modèle ajouté, et toute déviation par rapport à ce plan, avec sa raison.
