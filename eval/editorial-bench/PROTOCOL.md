# Protocole d'annotation du banc éditorial

Ce protocole fixe comment une note NomosX est annotée « publiable ou non », critère par critère, pour calibrer le jury de juges. Il s'appuie sur trois références : l'ICD 203 et la grille d'évaluation de l'ODNI (renseignement américain), les grilles d'évaluation des notes de politique publique, et les travaux 2026 sur la fiabilité des juges LLM.

## 1. Qui annote

**Annotateur de référence : Claude, en mode expert.** Il lit toute la note (jamais tronquée), note chaque critère sur l'échelle 0-3 de l'ODNI, cite le passage qui justifie chaque note, et annote **avant** d'avoir vu le verdict des juges. Une note est « réussie » sur un critère à partir de 2.

**Ancre humaine : Rodrigue, sur 6 notes, à l'aveugle.** Il annote 6 notes tirées au hasard sans voir les annotations de Claude ni celles des juges : publiable oui/non, plus une phrase. Environ 15 minutes.

Pourquoi les deux :

- Faire annoter par un LLM la référence qui servira à évaluer d'autres LLM est circulaire : c'est le même type d'outil qui produit et qui note. Une vérification humaine à l'aveugle est la parade reconnue.
- Le test de l'annotateur alternatif (Calderon et al., 2025) montre qu'un petit sous-ensemble annoté par un humain suffit pour justifier l'usage d'annotations LLM.
- Règle : les annotations de Claude ne servent de référence que si elles s'accordent avec Rodrigue au moins aussi bien que le jury. Sinon, on revient à une annotation humaine complète.

**Biais d'auto-préférence.** Pendant la calibration contre les annotations de Claude, la famille Anthropic est retirée du jury.

**Fiabilité d'un annotateur seul.** Sur la grille ICD 203, la fiabilité d'un évaluateur isolé est faible, celle de l'agrégat est bonne (Marcoci et al., 2019). C'est pourquoi on calibre un jury, pas un juge, et pourquoi l'annotation de référence cite ses preuves.

## 2. Échelle (adaptée de la grille ODNI)

| Note | Sens |
|---|---|
| 0 — insuffisant | Le critère est absent ou contredit dans la note |
| 1 — passable | Présent mais creux, générique ou non sourcé |
| 2 — bon | Présent, précis, sourcé |
| 3 — excellent | Présent, précis, sourcé et utile à une décision |

Réussi = 2 ou 3. `human_publishable` = 1 seulement si les huit critères sont réussis **et** si aucun défaut bloquant n'est présent (voir §4).

## 3. Les huit critères, ce qui compte, où regarder

| Critère | Réussi si… | Où regarder |
|---|---|---|
| `falsifiable_thesis` | Une phrase affirme quelque chose, avec un horizon daté, et une observation future pourrait la démentir | Synthèse en tête, verdict |
| `scenario_probability` | Le scénario central porte une probabilité **et** un intervalle cohérents entre eux et avec la synthèse | Bloc scénario central, tableau des scénarios |
| `required_elements` | Les six éléments sont présents en substance : taux de base (fréquence sur une classe nommée), cœur chiffré (≥ 3 chiffres avec unités et sources), carte des acteurs (acteurs nommés, intérêt, levier), points de bascule, ≥ 2 indicateurs observables, conséquences pour le décideur | Ancrage, preuves, carte des acteurs, scénarios, « quoi surveiller », recommandations |
| `ranked_sources` | Chaque section de fond s'appuie sur au moins une source primaire ou institutionnelle, présente dans la bibliographie | Preuves, chaîne causale, bibliographie |
| `counter_evidence` | Au moins une objection ou source contraire est exposée **et** traitée | Objection principale, hypothèses écartées |
| `conclusions_bounded` | Les projections sont signalées comme telles ; aucune affirmation ne dépasse ses sources | Verdict, chaîne causale |
| `decision_ready` | Un décideur peut nommer une action (qui, quoi, quand) ou un signal à surveiller avec ce qu'il changerait | Synthèse, recommandations, « quoi surveiller » |
| `format_style` | Structure stable, synthèse en tête, pas de répétitions, pas d'artefacts machine (balises, marqueurs bruts, texte corrompu) | Toute la note |

## 4. Défauts bloquants (publiable = 0, quels que soient les critères)

- Un chiffre central corrompu ou contradictoire (probabilité absente, « non établie » à la place d'un nombre, intervalle dégénéré type [9 %, 9 %]).
- Une source citée absente de la bibliographie.
- Des artefacts machine visibles par le lecteur (CSS ou marqueurs [SRC-N] en clair, phrases tronquées ou fusionnées).
- Une statistique centrale attribuée à une source qui ne la contient pas.

## 5. Format d'annotation

Dans `labels.csv` : `annotator` = `claude-expert` ou `rodrigue` ; `human_*` = 1 ou 0 (réussi ou non) ; `notes` = la note 0-3 de chaque critère et le défaut bloquant éventuel. Pour l'annotateur expert, le détail avec citations va dans `annotations/<id>.md`.

## 6. Règle de décision après calibration

| Kappa du jury contre la référence | Usage du critère |
|---|---|
| ≥ 0,6 | Peut bloquer la publication (`NOMOSX_BINARY_JUDGE=enforce`) |
| 0,4 – 0,6 | Indicatif seulement, affiché dans les statistiques |
| < 0,4 | Ne pas s'appuyer dessus ; revoir les consignes du critère |

Le contrôle de structure (`editorial-contract.ts`) est déterministe : il n'a pas besoin de calibration, mais chaque faux positif trouvé à l'annotation devient un test.

## Sources

- ICD 203, Analytic Standards — https://www.dni.gov/files/documents/ICD/ICD-203.pdf
- Grille de l'ODNI pour l'évaluation des standards (analyse critique) — https://timvangelder.com/2019/05/19/the-odni-rating-scale-issues-abound
- Marcoci et al. (2019), fiabilité de l'ICD 203 entre évaluateurs — https://www.ncbi.nlm.nih.gov/pmc/articles/PMC6330287/
- Calderon et al., The Alternative Annotator Test for LLM-as-a-Judge — https://arxiv.org/abs/2501.10970
- Dietz (2026), circularité des juges LLM — https://arxiv.org/pdf/2606.29033
- DEER (2026), consignes d'expert et accord juge/humain — https://arxiv.org/html/2512.17776v4
