-- Run once, before backfill. A short lock timeout avoids disrupting writers.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE TABLE public.source_lexical_cache (
  id text PRIMARY KEY REFERENCES public."Source"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  lex tsvector NOT NULL
);
CREATE INDEX source_lexical_cache_gin ON public.source_lexical_cache USING gin (lex);
CREATE FUNCTION public.sync_source_lexical_cache() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO public.source_lexical_cache (id, lex) VALUES
    (NEW.id, to_tsvector((CASE lower(coalesce(NEW.language,'en'))
      WHEN 'fr' THEN 'french'::regconfig
      WHEN 'es' THEN 'spanish'::regconfig
      WHEN 'pt' THEN 'portuguese'::regconfig
      WHEN 'de' THEN 'german'::regconfig
      WHEN 'it' THEN 'italian'::regconfig
      WHEN 'ru' THEN 'russian'::regconfig
      WHEN 'tr' THEN 'turkish'::regconfig
      ELSE 'english'::regconfig END), coalesce(NEW.title,'') || ' ' || coalesce(NEW.abstract,'')))
  ON CONFLICT (id) DO UPDATE SET lex = EXCLUDED.lex;
  RETURN NULL;
END;
$$;
CREATE TRIGGER source_lexical_insert AFTER INSERT ON public."Source"
  FOR EACH ROW EXECUTE FUNCTION public.sync_source_lexical_cache();
CREATE TRIGGER source_lexical_update AFTER UPDATE OF title, abstract ON public."Source"
  FOR EACH ROW WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.abstract IS DISTINCT FROM NEW.abstract)
  EXECUTE FUNCTION public.sync_source_lexical_cache();
COMMIT;
