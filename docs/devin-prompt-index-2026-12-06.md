# Devin — build and run the NomosX Index (own source pool)

## Context
NomosX must stop renting its sources. PR #53 (branch `claude/v2-density-fix`, base `v2/0-bench`) adds our own index:
- `lib/providers/nomosx-index.ts`: the scout queries the persisted `Source` table first (hybrid keyword + pgvector, RRF).
- `lib/index/*`: the atlas of open sources with licences (`catalogue.ts`), generic harvesters (OAI-PMH, institutional sitemaps), mappers (theses.fr, OpenAIRE, RePEc, ParlaMint).
- `scripts/index/*`: one ingester per source.
- `docs/index-runbook.md`: the run order. Read it first.

None of the ingesters has been run against the real sites (the authoring sandbox had no network). Your job: make them work for real, fill the index, keep it fresh, and prove the value.

## Non-negotiable rules
- Work on branches with PRs, never push to `main` directly. One PR per step below. Never commit secrets.
- Never ingest a source whose licence forbids commercial use. The test in `__tests__/lib/agent/index-harvest.test.ts` enforces it; do not weaken it.
- Honour robots.txt, keep the request delays, set the `NomosX-Index/1.0` user agent. Do not bypass a block or a rate limit. If a site refuses, drop it and note it.
- Store metadata plus the publisher's own description only; full text stays on-demand (reader). PMC commercial subset excepted.
- Do not touch the publication gate, the editorial thresholds or `PROTOCOL.md`.
- Any change to a mapper requires a test built on a REAL captured response (save the fixture under `__tests__/fixtures/index/`).

## Step 0 — Ground truth (PR "index: green on real stack")
1. Merge PR #53 into `v2/0-bench` if not done. `npx prisma generate`, `npx tsc --noEmit -p tsconfig.json`, Jest agent suites. Fix the pre-existing failure in `foresight-integrity.test.ts` or document why it fails.
2. Make sure the `Source` table has the pgvector HNSW index and the tsvector/GIN index the hybrid search needs (`scripts/db-enable-pgvector.mjs`, `scripts/db-enable-fts.mjs`). Measure `hybridSearch` latency on the current table (p50/p95, 20 queries).

## Step 1 — Probes and fixes (PR "index: probes")
Run section 0 of the runbook on the worker:
- `harvest-oai.ts --probe`: for each DEAD endpoint, find the correct base URL (repository docs, `?verb=Identify`), or remove it with a note. Run one real page per alive endpoint, save it as a fixture, and check `parseOaiPage` on it.
- `ingest-theses-fr.ts --probe`: check the real JSON keys against `mapThesesFr`, fix the mapper, add the fixture test.
- `harvest-repec.ts --probe`: confirm the RePEc:all location and that the archives resolve. If `all.repec.org` is not browsable over HTTP, find the documented way to list archives (Guilford protocol) and adapt.
- `harvest-sitemaps.ts --domains bruegel.org,iea.org,ecfr.eu,piie.com,ifri.org --max-pages 20 --dry-run`: report URLs found / documents extracted per domain. Tune `isPublicationUrl` on what you see (with tests), never by loosening robots handling.
Report: a table endpoint → alive / records per page / fields filled (title, abstract, year, authors, DOI).

## Step 2 — Backbone ingest (PR "index: backbone")
1. OpenAlex snapshot: `ingest-openalex-snapshot.ts --since 2010-01-01 --dry-run` first. Report how many works the scope filter keeps. Target 1–2M works for the first load (tighten `minYear` or the fields set if above). Then run it for real.
2. OpenAIRE projects: download `project.tar` of the latest OpenAIRE Graph dump (Zenodo), extract, `ingest-openaire-projects.ts --since 2018-01-01`.
3. theses.fr: `--since 2010-01-01`.
4. Embeddings: `EMBEDDING_BACKEND=local npx tsx scripts/reembed-sources.ts` (EmbeddingGemma, $0). Measure throughput (docs/s) and run it in the background on the worker. Report the coverage (`getEmbeddingStats`).
5. Storage: report DB size before/after. If above 20 GB, switch the vector column to `halfvec` in a migration (keep the model tag filter) and say what it saved.

## Step 3 — Weekly freshness (PR "index: scheduled refresh")
Create one scheduled job (Temporal cron if `TEMPORAL_ENABLED=1`, else the existing PG job queue / Railway cron), weekly, in this order:
`harvest-oai --from <last success>` → `harvest-repec` → `harvest-sitemaps --since <last success>` → `ingest-ecb-speeches --since <last success>` → `reembed-sources` (new rows only).
- Store the last-success timestamp per source (an `AgentAuditLog` row with agent `index_refresh` is enough, no schema change).
- One source failing must not stop the others. Log counts per source and a total.
- ParlaMint and the OpenAlex snapshot stay manual (quarterly) — document the commands in the runbook.

## Step 4 — Remaining sources (one PR each, same pattern: mapper + real-fixture test + script + catalogue status)
1. ParlaMint: download the plain-text corpora (English MT version preferred) from CLARIN.SI, run `ingest-parlamint.ts --countries FR,DE,GB,ES,IT,PL,NL,BE --since 2020-01-01`.
2. PMC Open Access, commercial subset only (`s3://pmc-oa-opendata`, no account), scoped to public health / health economics / epidemiology. Store the plain-text body as `SourceChunk` rows, not in `abstract`.
3. OpenCitations citation counts (small CSV) → update `citationCount` by DOI where ours is null or lower.
4. Legal: DILA (Légifrance / JORF, Licence Ouverte) and govinfo bulk (CRS reports, Federal Register — US public domain). Scope: texts in force and reports from 2015.
5. Update `catalogue.ts` statuses and the runbook.

## Step 5 — Wire the value into the pipeline (PR "index: retrieval quality")
1. `lib/providers/s2-passages.ts`: `findContradictingCitations` exists but is not called. Call it in the counter-evidence step for the top-5 cited papers that have an S2 id (needs `SEMANTICSCHOLAR_API_KEY`), feed confirmed contradictions as counter-evidence, freeze via `captureInput` (record/replay must stay 0-miss).
2. Passage-level retrieval: chunk the abstracts/bodies of indexed sources into `SourceChunk` (reuse `storeSourceChunks`), embed locally, and add a chunk-level arm to `nomosx-index` (return the best passage in `abstract`). Measure on 20 real questions: share of top-10 hits that are on-topic before/after (annotate yourself, protocol in the PR).
3. Replay the committed fixture: `npx tsx scripts/replay-run.ts --cassette .llm-cassettes/gulf-minerals.fixture.jsonl` must stay at 0 misses with `NOMOSX_INDEX=0`; document the expected drift with the index on.

## Step 6 — Prove it (final report in the last PR)
- `scripts/index/provider-value.ts --days 90` before and after one week of runs with the index on.
- Rows per provider in the index, embedding coverage, DB size, weekly refresh duration and cost.
- Share of sources in published notes that come from `nomosx-index` vs paid providers (Tavily, Exa, LinkUp, OpenAlex metered API, Cohere).
- A recommendation: which paid providers can be cut, with the numbers.

## Done means
- Every ingester has run at least once for real, with counts in the PR.
- Weekly refresh scheduled and observed once end to end.
- Index ≥ 1M sources, ≥ 95% embedded, hybrid search p95 < 500 ms.
- All tests green, replay fixture 0-miss with `NOMOSX_INDEX=0`.
- Catalogue and runbook up to date; anything dropped is listed with the reason.

Report in French, short: what ran, the numbers, what broke and how you fixed it, what is left.
