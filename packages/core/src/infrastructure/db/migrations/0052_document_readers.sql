CREATE TABLE "document_readers" (
	"document_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"external_id" text NOT NULL,
	"readers" text[] NOT NULL,
	"unknown" text,
	CONSTRAINT "document_readers_item_unique" UNIQUE("connection_id","external_id")
);
--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "readable_by" text DEFAULT 'workspace' NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "readers_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "unknown_reader_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "source_connection_id" text;--> statement-breakpoint
ALTER TABLE "document_readers" ADD CONSTRAINT "document_readers_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_readers" ADD CONSTRAINT "document_readers_document_fk" FOREIGN KEY ("workspace_id","document_id") REFERENCES "public"."documents"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_readers_workspace" ON "document_readers" USING btree ("workspace_id");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_source_connection_id_connections_id_fk" FOREIGN KEY ("source_connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_source_connection" ON "documents" USING btree ("source_connection_id") WHERE source_connection_id IS NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_readable_by" CHECK ("connections"."readable_by" IN ('workspace', 'source'));--> statement-breakpoint
ALTER TABLE "document_readers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_readers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- The API only reads it: with no policy for a write, PostgreSQL refuses one.
CREATE POLICY "document_readers_workspace_isolation" ON "document_readers" FOR SELECT
  USING (workspace_id = current_setting('app.workspace_id', true));--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker') THEN
    CREATE POLICY "document_readers_worker_cross_workspace" ON "document_readers" TO rag_worker USING (true) WITH CHECK (true);
  END IF;
END $$;--> statement-breakpoint
-- The documents of the workspace that the person of the request cannot read. `app.readers` has the names the
-- person goes by, one in each line. Without it, as with a key that acts for nobody, it is every restricted one.
-- A source that has not said for 23 hours who reads what may have taken an access away, so nobody reads it
-- then. With the hour that an answer stays in the cache, a removed access ends within a day.
-- The worker reads everything.
CREATE FUNCTION "documents_out_of_reach"() RETURNS TABLE ("document_id" text) LANGUAGE sql STABLE AS $$
  SELECT r.document_id
    FROM public.document_readers r
    LEFT JOIN public.connections c ON c.id = r.connection_id
   WHERE r.workspace_id = current_setting('app.workspace_id', true)
     AND NOT EXISTS (SELECT 1 FROM pg_roles w WHERE w.rolname = 'rag_worker' AND pg_has_role(w.oid, 'MEMBER'))
     AND NOT (r.readers && string_to_array(coalesce(current_setting('app.readers', true), ''), E'\n')
              AND coalesce(c.readers_confirmed_at > now() - interval '23 hours', false))
$$;--> statement-breakpoint
-- Restrictive, so it applies on top of the isolation of the workspace. The subquery does not depend on the
-- row, so PostgreSQL runs it once for each statement and looks each row up in its result.
DO $$
DECLARE
  target text;
  id_column text;
  outside text;
BEGIN
  FOR target IN
    SELECT unnest(ARRAY['documents', 'chunks', 'elements', 'original_files', 'document_contents', 'passage_vectors'])
    UNION ALL
    SELECT parent || '_p' || lpad(n::text, 2, '0')
      FROM unnest(ARRAY['document_contents', 'passage_vectors']) parent, generate_series(0, 31) n
  LOOP
    id_column := CASE target WHEN 'documents' THEN 'id' ELSE 'document_id' END;
    -- A file that was just sent has no document yet.
    outside := CASE target WHEN 'original_files' THEN 'document_id IS NULL OR ' ELSE '' END;
    EXECUTE format($f$
      CREATE POLICY %I ON %I AS RESTRICTIVE
        USING (%s%I NOT IN (SELECT o.document_id FROM documents_out_of_reach() o))
    $f$, target || '_readers', target, outside, id_column);
  END LOOP;
END $$;
