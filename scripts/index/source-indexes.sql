-- Execute as two standalone statements, never inside a migration transaction.
-- After any interrupted build inspect pg_index.indisvalid before retrying.
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_embedding_hnsw_idx
  ON public."Source" USING hnsw (embedding vector_cosine_ops)
  WHERE embedding IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS source_fts_gin
  ON public."Source" USING gin (to_tsvector('english', coalesce(title,'') || ' ' || coalesce(abstract,'')));


-- 2026-12-06 update — the english-only GIN above is superseded: the corpus is
-- ~20% French. Use the multilingual per-row-language expression instead
-- (must match the sparseSearch query expression exactly), plus the partial
-- selection index that keeps the embedding driver O(batch) at high coverage.
-- Prefer scripts/index/install-production-indexes.ts which runs all of this.
-- NOTE: SET maintenance_work_mem does NOT carry across prisma pool connections —
-- run DDL through one psql session when tuning build memory.
