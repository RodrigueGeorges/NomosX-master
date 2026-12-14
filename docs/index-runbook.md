# NomosX Index — runbook

Our own source pool: every scout queries it first (`nomosx-index` provider,
hybrid keyword + vector). The ingesters below fill it from open data. The
atlas of sources, licences and status lives in `lib/index/catalogue.ts`.

Run on the worker (network + disk), never in CI. Every script has `--dry-run`;
the network-facing ones have `--probe`.

**Embedding (production lessons 2026-12-06):** do NOT use the CPU-local
EmbeddingGemma for the backbone — measured 0.5–0.9 docs/s, weeks for 1M rows.
The canonical model is `nemotron-3.5-embed-1b` via NVIDIA NIM (free dev tier,
~1000 docs/min sharded, native 2048 truncated to 1536 — separation measured
unchanged, cross-lingual FR/EN validated). Run three shards:

```bash
EMBEDDING_BACKEND=nvidia node --env-file=.env.local --import tsx scripts/index/embed-backbone.ts --rpm 100 --batch 50 --shard 0/3   # + 1/3, 2/3
```

Vectors are written to the pgvector column only (6 KB/row), never duplicated
into the legacy Float[] column. NIM rejects batches containing a row that
trips content-safety screening (HTTP 422) — the driver bisects and tags them
`excluded:content-screening` (~0.3% of an academic corpus; they stay covered
by lexical search, never wrong-space embedded). Rows tagged `excluded:` must
be reset (`UPDATE "Source" SET "embeddingModel"='none'`) if the backend
changes — OpenAI has no such screening. Fallback: `EMBEDDING_BACKEND=openai`
when the account is funded (~$6 for the full backbone at 2000-char truncation).
OpenAI and Cohere accounts were both measured dead (429/402) on 2026-12-06.

## 0. Probe (5 min, no writes)

```bash
npx tsx --env-file=.env.local scripts/index/harvest-oai.ts --probe
npx tsx --env-file=.env.local scripts/index/ingest-theses-fr.ts --probe
npx tsx --env-file=.env.local scripts/index/harvest-repec.ts --probe
npx tsx --env-file=.env.local scripts/index/harvest-sitemaps.ts --domains bruegel.org,iea.org,ecfr.eu --max-pages 20 --dry-run
```

Fix or drop any DEAD endpoint in `OAI_ENDPOINTS` before the full run.

## 1. Backbone (once, then quarterly)

**Production first load:** check the database quota (not the worker volume)
and the existing index definitions. `scripts/index/source-indexes.sql` builds
the Source cosine HNSW and keyword GIN concurrently. Execute each statement
separately outside a transaction; verify `indisvalid` and `indisready` for
both indexes before setting `ENABLE_PG_FTS=1` on an index-enabled worker.

**Exact lexical rank cache (optional, default off).** `node scripts/index/bench-lexical-cache.cjs`
compares ordered top-ten IDs and scores for 20 deterministic titles within a
repeatable-read transaction. Only the comparison table and its indexes are
temporary. On the production worker the joined cache query took 169/221 ms
(p50/p95), versus 2440/3779 ms for the expression query; no ranking drift.
This is lexical SQL, not end-to-end search, and not a relevance evaluation.

To install after approval, verify database headroom (the temporary table and
indexes used 82,722,816 bytes for 33,479 rows, excluding WAL) and ensure every
Source writer can write to the cache under its production role. Run
`scripts/index/install-lexical-cache.sql` as one transaction, then
`node scripts/index/backfill-lexical-cache.cjs`. This is a separate derived
table, not a rewrite of Source. Inserts and text edits maintain it inside the
writer's transaction. A writer without cache privileges would fail its write.
Enable `NOMOSX_FTS_CACHE=1` only with zero missing rows, a verified `SELECT`
grant for readers, an index-enabled release and `ENABLE_PG_FTS=1`. Unsetting
the cache flag restores the expression query without deleting data; it does
not remove the maintenance triggers.

For a first OpenAlex load without replacing existing rows:

```bash
node --import tsx scripts/index/ingest-openalex-snapshot.ts --since 2010-01-01 --min-year 2010 --max-works 2000000 --insert-only
```

`--since` selects update partitions, not publication years. The cap counts
selected records in manifest order, including existing IDs; it is not a
promise of two million new rows or a statistically representative sample.
Only CC0/CC BY primary locations are accepted for abstract storage. Source
fixture `openalex-W373774357.json` was captured from the public manifest's
`updated_date=2016-06-24/part_0000.gz` (OpenAlex ID in filename).

| Step | Command | Volume |
|---|---|---|
| OpenAlex snapshot (scoped) | `scripts/index/ingest-openalex-snapshot.ts --since 2010-01-01 --dry-run` then without | 1–5M works (decide the scope from the dry-run %) |
| OpenAIRE projects | download `project.tar` (Zenodo, OpenAIRE Graph), `tar xf` → `scripts/index/ingest-openaire-projects.ts --dir … --since 2018-01-01` | ~1M grants |
| theses.fr | `scripts/index/ingest-theses-fr.ts --since 2010-01-01 --max 200000` | ~150k theses |

## 2. Policy & grey literature (weekly, incremental)

| Step | Command |
|---|---|
| OAI repositories (HAL, arXiv econ/q-fin, EconStor, SSOAR, OpenEdition, Persée, Zenodo, World Bank, FRASER, DOAJ, UN Digital Library) | `scripts/index/harvest-oai.ts --from <last run>` |
| RePEc working papers (NBER, IMF, BIS, ECB, Fed, BoE, Banque de France, CEPR, OECD, World Bank, CESifo, IZA…) | `scripts/index/harvest-repec.ts` |
| Institutional sitemaps (560+ think tanks, IGOs, central banks) | `scripts/index/harvest-sitemaps.ts --since <last run>` |
| ECB speeches | `scripts/index/ingest-ecb-speeches.ts --since <last run>` |
| Parliamentary debates (ParlaMint, CC BY) | download from CLARIN.SI, extract → `scripts/index/ingest-parlamint.ts --dir … --countries FR,DE,GB,ES,IT,PL --since 2020-01-01` |

## 2b. Weekly freshness (automatic)

`POST /api/cron/index-refresh` (CRON_SECRET) enqueues one durable `index_refresh`
Job per ISO week. The worker runs `lib/index/refresh.ts`: OAI → RePEc →
sitemaps → ECB speeches → reembed (new rows only, `--max 2000`). Each source
is failure-isolated; per-source last-success timestamps live in AgentAuditLog
(`agent=index_refresh`, `action=SOURCE_OK`) and become the next `--from`/`--since`.

Manual quarterly (not in the weekly tick):

```bash
# OpenAlex snapshot — newest-first, insert-only, resumable via --skip-parts N
node --import tsx scripts/index/ingest-openalex-snapshot.ts --since 2010-01-01   --min-year 2010 --max-works 1000000 --insert-only --newest-first [--skip-parts N]
# ParlaMint — download CLARIN.SI first, then:
node --import tsx scripts/index/ingest-parlamint.ts --dir <extracted> --countries FR,DE,GB,ES,IT,PL --since 2020-01-01
```

Probe results 2026-12-06: SSOAR OAI times out (documented endpoint correct,
service unresponsive — retry before dropping); Persée OAI in maintenance
(503, all agents); RePEc all.repec.org unreachable from both local and worker
networks; ifri.org refuses robots.txt (403 — domain not crawled, per policy);
iea.org absent from the feed registry.

Licence note: OpenAlex `primary_location.license` is the full-text licence at
the publisher landing page, NOT the licence of the CC0 snapshot metadata we
store (title/abstract/topics). Full text is never ingested. Filtering rows on
it would cut the backbone yield to ~0.2% for no legal benefit — the licence
is still recorded in `raw` for audit.

## 3. Measure

`scripts/index/provider-value.ts --days 90` — which providers feed published
notes. Cut paid providers whose share the index now covers.

## Storage budget

Each source ≈ 1.5 KB text + 6 KB vector (1536-d padded). 2M sources ≈ 15 GB.
Next step when the index passes ~5M rows: `halfvec` (−50 %) and a dedicated
`IndexChunk` table for passage-level retrieval (OpenScholar pattern).

## Licences (enforced by test)

Never ingested: S2ORC full text (CC BY-NC), recent CORE dumps (paid), BIS
speeches (non-commercial), Overton (subscription). PMC: commercial subset only.

---

## Reprise autonome et déploiement — état au 2026-12-06 soir

### Ce qui tourne sans intervention (tant que la machine locale reste allumée)

`scripts/index/finish-production.ts` (pid persistant, logs dans `logs/finish-production.log`) enchaîne :
1. attente de validation HNSW (`indisvalid=true`) — construction lancée sur Neon ;
2. relance immédiate des 3 shards d'embedding backbone (`EMBEDDING_BACKEND=nvidia`) — le backbone (~1M lignes restantes) est le goulot le plus long ;
3. installation du GIN multilingue + index partiel de sélection (`install-production-indexes.ts`) ;
4. bench final dense/sparse/hybride (`bench-retrieval-final.ts`, résultats dans `logs/bench-final.log`) — cible p95 < 500ms ;
5. relance des ingesteurs OAI (`harvest-oai.ts --from 2025-09-01`) et ECB (`ingest-ecb-speeches.ts`).

Chaque phase est idempotente (état dans `logs/finish-production-state.json`) — relancer le script reprend où c'était.

### Si la machine redémarre avant la fin

1. Vérifier si la construction HNSW a survécu : `SELECT indisvalid FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname='source_embedding_hnsw_idx'`. Un `CREATE INDEX CONCURRENTLY` tué laisse un index INVALIDE — le DROPper puis relancer `scripts/index/source-indexes.sql` (HNSW seul).
2. Relancer : `node --env-file=../.env.local --import tsx scripts/index/finish-production.ts` depuis `.deploy-main` (détaché). Tout le reste est repris automatiquement.

### Déploiement worker Railway — étapes manuelles restantes (bloquantes)

1. **Le `RAILWAY_TOKEN` de `.env.local` est expiré** (vérifié : `railway list` → Unauthorized) — le régénérer sur railway.app.
2. Fusionner `v2/0-bench` dans `main` : fast-forward exact (82 commits d'avance, 0 divergence au 2026-12-06) — `git push origin v2/0-bench:main`. Contient toute la ligne v2, pas seulement l'index : à décider en connaissance de cause.
3. Variables d'environnement worker à définir : `EMBEDDING_BACKEND=nvidia`, `ENABLE_PG_FTS=1` ; `NOMOSX_FTS_CACHE=1` seulement après installation+backfill du cache lexical (`install-lexical-cache.sql` multilingue + `backfill-lexical-cache.cjs`) et vérification de couverture.
4. Redéployer le service worker.

### Décisions architecturales prises (ne pas revenir dessus sans mesure)

- **nemotron-3.5-embed-1b est le backend canonique** (gratuit, cross-lingue validé, 1536 dims par troncature lossless). OpenAI rechargé = fallback documenté (~$6 suffiraient pour tout réencoder).
- **pgvector-only writes** : pas de double écriture Float[]+vector (~18 GB économisés à 2M lignes).
- **FTS multilingue** : stemming par langue de ligne (fr/es/pt/de/it/ru/tr) — l'expression CASE du cache lexical, de la requête et de l'index doivent rester strictement identiques.
- **PMC full-text bulk : rejeté pour l'instant** — OpenAlex couvre déjà les métadonnées PubMed, et 2,5M textes intégraux (~37GB + 12-20M chunks à encoder) dépassent la capacité Neon/embedding. La voie correcte est le **chunking paresseux** (chunks stockés à la demande pour les documents réellement exploités par le pipeline).
- **`halfvec` migration** à préparer avant saturation : projection ~18-20 GB à couverture complète.

## Restauration — sauvegarde Drive (2026-12-14)

Le dump de l'index est sauvegardé hors machine sur le Google Drive de Rodrigue
(dossier privé, aucun lien de partage) :

- **Chemin** : `gdrive:NomosX-backups/2026-12/source-2026-12-08T20-36-52-324Z.dump`
- **Taille** : 11,67 GiB (12 528 555 121 octets)
- **SHA-256** : `23491ba8dae800f8afffa9ad891322fe4ca108319afac3ffe2350494ace75276`
  (fichier `.sha256` copié à côté du dump dans le même dossier Drive)
- **MD5** : `9a9b18b513e7b3a243386e19ba4a089f` — vérifié identique local/distant
  le 2026-12-14, `rclone check --one-way` : 0 différence
- **Date de l'envoi** : 2026-12-14 (durée ~31 min à ~5 Mo/s)
- **Le dump local a été supprimé** après double vérification — seul le
  `.sha256` reste sur la machine (`C:\Users\DELL\NomosX-backups\`).

### Procédure de restauration

```bash
# 1. rapatrier (le remote gdrive est déjà configuré sur la machine)
rclone copy gdrive:NomosX-backups/2026-12/source-2026-12-08T20-36-52-324Z.dump ./restore/ --progress

# 2. vérifier l'intégrité AVANT toute restauration
certutil -hashfile restore/source-2026-12-08T20-36-52-324Z.dump SHA256
# doit donner exactement : 23491ba8dae800f8afffa9ad891322fe4ca108319afac3ffe2350494ace75276

# 3. restaurer dans Postgres
pg_restore --clean --if-exists -d <DATABASE_URL> restore/source-2026-12-08T20-36-52-324Z.dump
```

Aucun identifiant ni jeton n'est stocké dans ce document — la configuration
rclone (jamais commitée) vit dans le profil utilisateur de la machine.
