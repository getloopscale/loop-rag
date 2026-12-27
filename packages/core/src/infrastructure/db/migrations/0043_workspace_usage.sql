-- What each workspace stores, and its limits (#424).
--
-- Triggers keep the counts, so that a cascade, the purge of the trash or the previous release count
-- too. They run once for each statement: removing a collection of 10,000 documents changes the row
-- once. The row stays locked until the write ends, so two writes cannot both take the last place.
CREATE TABLE "workspace_usage" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"documents" bigint DEFAULT 0 NOT NULL,
	"stored_bytes" bigint DEFAULT 0 NOT NULL,
	"max_documents" bigint,
	"max_stored_bytes" bigint,
	"max_questions_per_month" bigint
);--> statement-breakpoint
CREATE TABLE "workspace_questions" (
	"workspace_id" text NOT NULL,
	"month" date NOT NULL,
	"questions" bigint NOT NULL,
	CONSTRAINT "workspace_questions_workspace_id_month_pk" PRIMARY KEY("workspace_id","month")
);--> statement-breakpoint
-- One entry for each workspace, locked in one order, so that two purges at the same time do not
-- wait for each other. Each is written in its own scope: a cascade runs as the owner of the tables,
-- who is under their policies, and the purges of the worker have no scope. The caller
-- gets its scope back.
CREATE FUNCTION add_workspace_usage(changed_workspaces text[], more_documents bigint[], more_bytes bigint[]) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  caller_scope text := coalesce(current_setting('app.workspace_id', true), '');
  changed record;
BEGIN
  FOR changed IN
    SELECT c.id, c.docs, c.bytes FROM unnest(changed_workspaces, more_documents, more_bytes) AS c (id, docs, bytes)
     WHERE c.docs <> 0 OR c.bytes <> 0 ORDER BY c.id
  LOOP
    PERFORM set_config('app.workspace_id', changed.id, true);
    INSERT INTO workspace_usage AS u (workspace_id, documents, stored_bytes)
    VALUES (changed.id, changed.docs, changed.bytes)
    ON CONFLICT (workspace_id) DO UPDATE
       SET documents = u.documents + EXCLUDED.documents, stored_bytes = u.stored_bytes + EXCLUDED.stored_bytes;
  END LOOP;
  PERFORM set_config('app.workspace_id', caller_scope, true);
END $$;--> statement-breakpoint
CREATE FUNCTION count_documents() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM add_workspace_usage(array_agg(s.w), array_agg(s.n), array_agg(0::bigint))
      FROM (SELECT workspace_id AS w, count(*) AS n FROM new_rows WHERE deleted_at IS NULL GROUP BY 1) s;
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM add_workspace_usage(array_agg(s.w), array_agg(-s.n), array_agg(0::bigint))
      FROM (SELECT workspace_id AS w, count(*) AS n FROM old_rows WHERE deleted_at IS NULL GROUP BY 1) s;
  ELSE
    PERFORM add_workspace_usage(array_agg(s.w), array_agg(s.n), array_agg(0::bigint))
      FROM (SELECT w, sum(n)::bigint AS n
              FROM (SELECT workspace_id AS w, 1 AS n FROM new_rows WHERE deleted_at IS NULL
                    UNION ALL SELECT workspace_id, -1 FROM old_rows WHERE deleted_at IS NULL) both_sides
             GROUP BY 1 HAVING sum(n) <> 0) s;
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
-- The length of a text is in its header: a long one is not read to be counted.
CREATE FUNCTION count_text_bytes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM add_workspace_usage(array_agg(s.w), array_agg(0::bigint), array_agg(s.n))
      FROM (SELECT workspace_id AS w, sum(octet_length(content))::bigint AS n FROM new_rows GROUP BY 1) s;
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM add_workspace_usage(array_agg(s.w), array_agg(0::bigint), array_agg(-s.n))
      FROM (SELECT workspace_id AS w, sum(octet_length(content))::bigint AS n FROM old_rows GROUP BY 1) s;
  ELSE
    PERFORM add_workspace_usage(array_agg(s.w), array_agg(0::bigint), array_agg(s.n))
      FROM (SELECT w, sum(n)::bigint AS n
              FROM (SELECT workspace_id AS w, octet_length(content) AS n FROM new_rows
                    UNION ALL SELECT workspace_id, -octet_length(content) FROM old_rows) both_sides
             GROUP BY 1 HAVING sum(n) <> 0) s;
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
-- The size of an uploaded file never changes.
CREATE FUNCTION count_file_bytes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM add_workspace_usage(array_agg(s.w), array_agg(0::bigint), array_agg(s.n))
      FROM (SELECT workspace_id AS w, sum(size_bytes)::bigint AS n FROM new_rows GROUP BY 1) s;
  ELSE
    PERFORM add_workspace_usage(array_agg(s.w), array_agg(0::bigint), array_agg(-s.n))
      FROM (SELECT workspace_id AS w, sum(size_bytes)::bigint AS n FROM old_rows GROUP BY 1) s;
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
-- No write may come between the first count and the triggers.
LOCK TABLE "documents", "document_contents", "original_files" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
-- The owner of the tables is under their policies too, and this count crosses every workspace.
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_contents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "original_files" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO workspace_usage (workspace_id, documents, stored_bytes)
SELECT w, sum(docs), sum(bytes) FROM (
  SELECT workspace_id AS w, count(*) AS docs, 0 AS bytes FROM documents WHERE deleted_at IS NULL GROUP BY 1
  UNION ALL SELECT workspace_id, 0, sum(octet_length(content)) FROM document_contents GROUP BY 1
  UNION ALL SELECT workspace_id, 0, sum(size_bytes) FROM original_files GROUP BY 1
) stored GROUP BY w;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_contents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "original_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TRIGGER "documents_count_insert" AFTER INSERT ON "documents" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION count_documents();--> statement-breakpoint
CREATE TRIGGER "documents_count_update" AFTER UPDATE ON "documents" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION count_documents();--> statement-breakpoint
CREATE TRIGGER "documents_count_delete" AFTER DELETE ON "documents" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION count_documents();--> statement-breakpoint
CREATE TRIGGER "document_contents_count_insert" AFTER INSERT ON "document_contents" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION count_text_bytes();--> statement-breakpoint
CREATE TRIGGER "document_contents_count_update" AFTER UPDATE ON "document_contents" REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION count_text_bytes();--> statement-breakpoint
CREATE TRIGGER "document_contents_count_delete" AFTER DELETE ON "document_contents" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION count_text_bytes();--> statement-breakpoint
CREATE TRIGGER "original_files_count_insert" AFTER INSERT ON "original_files" REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION count_file_bytes();--> statement-breakpoint
CREATE TRIGGER "original_files_count_delete" AFTER DELETE ON "original_files" REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION count_file_bytes();--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['workspace_usage', 'workspace_questions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', target);
    EXECUTE format($f$
      CREATE POLICY %I ON %I
        USING      (workspace_id = current_setting('app.workspace_id', true))
        WITH CHECK (workspace_id = current_setting('app.workspace_id', true))
    $f$, target || '_workspace_isolation', target);
    -- The worker reads the use of every workspace.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker') THEN
      EXECUTE format('CREATE POLICY %I ON %I TO rag_worker USING (true) WITH CHECK (true)',
                     target || '_worker_cross_workspace', target);
    END IF;
  END LOOP;
END $$;
