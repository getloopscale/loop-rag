-- The text of a document leaves `documents.metadata`, in two releases (#343).
--
-- This one adds the place for it. From here on the service writes the text and the job id to both
-- places and reads the new one first, so the previous release can still run on this database. The
-- next one moves what is left and takes the text out of `metadata`.
ALTER TABLE "documents" ADD COLUMN "ingest_job_id" text;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_workspace_id_id_unique" UNIQUE("workspace_id","id");--> statement-breakpoint
-- Partitioned by workspace, which every read has. Each vacuum and index build then covers a part
-- of the texts. The number of partitions cannot change without a rewrite of the table.
CREATE TABLE "document_contents" (
	"workspace_id" text NOT NULL,
	"document_id" text NOT NULL,
	"version" integer NOT NULL,
	"content" text COMPRESSION lz4 NOT NULL,
	"loaded_chunks" text COMPRESSION lz4,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_contents_workspace_id_document_id_version_pk" PRIMARY KEY("workspace_id","document_id","version"),
	CONSTRAINT "document_contents_document_fk" FOREIGN KEY ("workspace_id","document_id") REFERENCES "public"."documents"("workspace_id","id") ON DELETE cascade ON UPDATE no action
) PARTITION BY HASH ("workspace_id");--> statement-breakpoint
ALTER TABLE "document_contents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_contents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "document_contents_workspace_isolation" ON "document_contents"
  USING      (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));--> statement-breakpoint
-- A query on the parent table is held by the policy of the parent. The same policy goes on each
-- partition, because the grants reach them too and a query can name one.
DO $$
DECLARE
  part text;
BEGIN
  FOR n IN 0..31 LOOP
    part := 'document_contents_p' || lpad(n::text, 2, '0');
    EXECUTE format('CREATE TABLE %I PARTITION OF document_contents FOR VALUES WITH (MODULUS 32, REMAINDER %s)', part, n);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', part);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', part);
    EXECUTE format($f$
      CREATE POLICY %I ON %I
        USING      (workspace_id = current_setting('app.workspace_id', true))
        WITH CHECK (workspace_id = current_setting('app.workspace_id', true))
    $f$, part || '_workspace_isolation', part);
  END LOOP;
END $$;
