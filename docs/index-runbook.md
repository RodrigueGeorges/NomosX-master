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
