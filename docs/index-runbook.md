# NomosX Index — runbook

Our own source pool: every scout queries it first (`nomosx-index` provider,
hybrid keyword + vector). The ingesters below fill it from open data. The
atlas of sources, licences and status lives in `lib/index/catalogue.ts`.

Run on the worker (network + disk), never in CI. Every script has `--dry-run`;
the network-facing ones have `--probe`. After any ingest, embed with the local
model ($0): `EMBEDDING_BACKEND=local npx tsx scripts/reembed-sources.ts`.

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
