-- The words of a passage are indexed with the rules of English, Portuguese and Spanish at once, with
-- and without accents. No language is detected, so a text that mixes them is found too.
--
-- The new column is computed for every passage inside this migration. `chunks` is locked meanwhile.
-- Every name below is from pg_catalog on purpose: pg_restore computes the column with an empty search_path.
CREATE FUNCTION "looprag_search_vector"("content" text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT to_tsvector('pg_catalog.english', plain) ||
         to_tsvector('pg_catalog.portuguese', content) || to_tsvector('pg_catalog.portuguese', plain) ||
         to_tsvector('pg_catalog.spanish', content) || to_tsvector('pg_catalog.spanish', plain)
    FROM (SELECT translate(content,
                           'áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ',
                           'aaaaaeeeeiiiiooooouuuucnAAAAAEEEEIIIIOOOOOUUUUCN') AS plain) AS s
$$;--> statement-breakpoint
-- The words a person asks for, each with all its forms. A word that one of the languages treats as
-- empty ("the", "como") is left out, because the index of the other two has it in most passages.
CREATE FUNCTION "looprag_search_words"("question" text) RETURNS tsquery[]
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT coalesce(array_agg(DISTINCT forms), '{}')
    FROM (
      SELECT (SELECT string_agg('''' || replace(replace(form, '\', '\\'), '''', '''''') || '''', ' | ')
                FROM unnest(tsvector_to_array(looprag_search_vector(word))) AS form)::tsquery AS forms
        FROM regexp_split_to_table(question, '\s+') AS word
       WHERE word !~ '^-[^\s-]'
         AND to_tsvector('pg_catalog.english', word) <> ''
         AND to_tsvector('pg_catalog.portuguese', word) <> ''
         AND to_tsvector('pg_catalog.spanish', word) <> ''
    ) AS w
$$;--> statement-breakpoint
-- The question as a query: any of its words, or every one of them. As before, "words in quotes" have
-- to be together in the passage, and -word must not be in it.
CREATE FUNCTION "looprag_search_query"("question" text, "every_word" boolean) RETURNS tsquery
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT string_agg('(' || part || ')', ' & ')::tsquery
    FROM (
      SELECT string_agg('(' || word::text || ')', CASE WHEN every_word THEN ' & ' ELSE ' | ' END) AS part
        FROM unnest(looprag_search_words(question)) AS word
      UNION ALL
      SELECT (SELECT string_agg('(' || form::text || ')', ' | ')
                FROM (VALUES (phraseto_tsquery('pg_catalog.english', phrase[1])),
                             (phraseto_tsquery('pg_catalog.portuguese', phrase[1])),
                             (phraseto_tsquery('pg_catalog.spanish', phrase[1]))) AS f(form)
               WHERE numnode(form) > 0)
        FROM regexp_matches(question, '"([^"]+)"', 'g') AS phrase
      UNION ALL
      SELECT '!(' || excluded::text || ')'
        FROM regexp_matches(question, '(?:^|\s)-([^\s"-]\S*)', 'g') AS m,
             unnest(looprag_search_words(m[1])) AS excluded
    ) AS parts
   WHERE part IS NOT NULL
$$;--> statement-breakpoint
ALTER TABLE "chunks" DROP COLUMN "text_search";--> statement-breakpoint
ALTER TABLE "chunks" ADD COLUMN "text_search" tsvector
  GENERATED ALWAYS AS (looprag_search_vector("text")) STORED;--> statement-breakpoint
CREATE INDEX "chunks_text_search_idx" ON "chunks" USING GIN ("text_search");
