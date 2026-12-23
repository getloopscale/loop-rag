-- Two rules about documents.
--
-- 1. A wiki page is identified by its id, not by its text. The unique index on the content hash
--    refused a second page created from the same template, so wiki pages leave the index (#339).
-- 2. A document or a connection belongs to a collection of its own workspace. The foreign key on
--    collection_id alone accepts a collection of any tenant, because foreign key checks do not go
--    through row level security (#341).
--
-- FORCE is lifted for the duration of this transaction. With it, the table owner sees no row
-- without a workspace in the session, so the check and the backfill below would find nothing and
-- report success. Other roles are bound by the policies the whole time.
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "connections" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "collections" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- Rows that already break rule 2 are reported, never moved or deleted: which workspace should
-- keep them is a decision for a person. The transaction rolls back and the schema stays as it was.
DO $$
DECLARE
  bad_documents text;
  bad_connections text;
BEGIN
  SELECT count(*) || ' (' || string_agg(d.id, ', ' ORDER BY d.id) FILTER (WHERE d.n <= 20) || ')'
    INTO bad_documents
    FROM (
      SELECT d.id, row_number() OVER (ORDER BY d.id) AS n
        FROM documents d JOIN collections c ON c.id = d.collection_id
       WHERE c.workspace_id <> d.workspace_id
    ) d;
  SELECT count(*) || ' (' || string_agg(x.id, ', ' ORDER BY x.id) FILTER (WHERE x.n <= 20) || ')'
    INTO bad_connections
    FROM (
      SELECT x.id, row_number() OVER (ORDER BY x.id) AS n
        FROM connections x JOIN collections c ON c.id = x.collection_id
       WHERE c.workspace_id <> x.workspace_id
    ) x;
  IF bad_documents IS NOT NULL OR bad_connections IS NOT NULL THEN
    RAISE EXCEPTION 'rows in a collection of another workspace: documents %, connections %',
      coalesce(bad_documents, '0'), coalesce(bad_connections, '0')
      USING HINT = 'Up to 20 ids per table are listed. Move or delete the rows, then run migrate again.';
  END IF;
END $$;--> statement-breakpoint

ALTER TABLE "collections" ADD CONSTRAINT "collections_workspace_id_id_unique" UNIQUE("workspace_id","id");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_workspace_collection_fk" FOREIGN KEY ("workspace_id","collection_id") REFERENCES "public"."collections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_workspace_collection_fk" FOREIGN KEY ("workspace_id","collection_id") REFERENCES "public"."collections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

DROP INDEX "documents_collection_sha256_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "documents_collection_sha256_unique" ON "documents" USING btree ("collection_id","sha256_hash") WHERE sha256_hash != '' AND source_type <> 'wiki';--> statement-breakpoint

-- The wiki agent used to recognise its own drafts by the content hash. It now looks for this key,
-- and without it the first run after the upgrade would draft every page again.
UPDATE "documents" SET "idempotency_key" = 'wiki-agent:' || "sha256_hash"
 WHERE "source_type" = 'wiki'
   AND "idempotency_key" IS NULL
   AND "sha256_hash" <> ''
   AND "metadata" -> 'okf' ->> 'description' LIKE 'Auto-drafted%';--> statement-breakpoint

ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "connections" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "collections" FORCE ROW LEVEL SECURITY;
