-- Execute as two standalone statements, never inside a migration transaction.
-- After any interrupted build inspect pg_index.indisvalid before retrying.
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_embedding_hnsw_idx
  ON public."Source" USING hnsw (embedding vector_cosine_ops)
  WHERE embedding IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS source_fts_gin
  ON public."Source" USING gin (to_tsvector('english', coalesce(title,'') || ' ' || coalesce(abstract,'')));
