-- PostgreSQL reads the "-2025" of "policy-2025.txt" as a negative number, so "2025" did not find the
-- document. The parts of a name are now apart whatever separates them, and a word of the question that has
-- a digit is read both ways: "policy-2025" is also "policy" next to "2025".
CREATE OR REPLACE FUNCTION "looprag_passage_vector"("content" text, "document_name" text, "section" text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  -- PostgreSQL reads "ABC-123.pdf" as the name of a file, one word. The second time it has its parts.
  SELECT looprag_search_vector(content) ||
         looprag_search_vector(concat_ws(' ', document_name, translate(document_name, './_\-', '     '), section))
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "looprag_search_words"("question" text) RETURNS tsquery[]
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT coalesce(array_agg(DISTINCT forms), '{}')
    FROM (
      SELECT CASE WHEN word ~ '\d' THEN
               (SELECT string_agg('(' || form::text || ')', ' | ')
                  -- The dot of "3.5" stays, because "3 5" is another thing.
                  FROM (SELECT DISTINCT phraseto_tsquery(language::regconfig, reading) AS form
                          FROM unnest(ARRAY['pg_catalog.english', 'pg_catalog.portuguese', 'pg_catalog.spanish']) AS language,
                               unnest(ARRAY[word, translate(word, CASE WHEN word ~ '[[:alpha:]]' THEN '-_./\' ELSE '-_' END, '     ')]) AS reading) AS f
                 WHERE numnode(form) > 0)
             ELSE
               (SELECT string_agg('''' || replace(replace(form, '\', '\\'), '''', '''''') || '''', ' | ')
                  FROM unnest(tsvector_to_array(looprag_search_vector(word))) AS form)
             END::tsquery AS forms
        FROM regexp_split_to_table(question, '\s+') AS word
       WHERE word !~ '^-[^\s-]'
         AND to_tsvector('pg_catalog.english', word) <> ''
         AND to_tsvector('pg_catalog.portuguese', word) <> ''
         AND to_tsvector('pg_catalog.spanish', word) <> ''
    ) AS w
$$;--> statement-breakpoint
DROP TRIGGER "chunks_write_search_vector" ON "chunks";--> statement-breakpoint
-- The owner of the tables is under their policies too, and this crosses every workspace.
ALTER TABLE "chunks" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Only the names that were read wrong. The words of the text are already there.
UPDATE "chunks" c SET "text_search" = c.text_search || looprag_search_vector(translate(d.name, './_\-', '     '))
  FROM "documents" d WHERE d.id = c.document_id AND d.name ~ '-\d';--> statement-breakpoint
ALTER TABLE "chunks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TRIGGER "chunks_write_search_vector"
  BEFORE INSERT OR UPDATE OF "text", "section_title", "text_search" ON "chunks"
  FOR EACH ROW EXECUTE FUNCTION "looprag_write_search_vector"();
