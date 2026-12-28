-- A word with a digit, such as "TL-40", is a code: its parts have to be together in the passage. Any
-- part was enough before, so "TL-40" found every passage with "TL-45" too.
--
-- Only how the question is read changes. No index is built and no passage is written.
CREATE OR REPLACE FUNCTION "looprag_search_words"("question" text) RETURNS tsquery[]
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT coalesce(array_agg(DISTINCT forms), '{}')
    FROM (
      SELECT CASE WHEN word ~ '\d' THEN
               (SELECT string_agg('(' || form::text || ')', ' | ')
                  FROM (VALUES (phraseto_tsquery('pg_catalog.english', word)),
                               (phraseto_tsquery('pg_catalog.portuguese', word)),
                               (phraseto_tsquery('pg_catalog.spanish', word))) AS f(form)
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
$$;
