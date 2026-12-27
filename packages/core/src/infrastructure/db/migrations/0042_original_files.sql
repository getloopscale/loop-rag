-- The files as they were uploaded (#423). The bytes are in a storage that speaks the S3 protocol,
-- when one is set, and this table names them. The previous release ignores it: a document that gets
-- a new text while that release runs keeps the file of the text before.
CREATE TABLE "original_files" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"document_id" text,
	"name" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attached_at" timestamp with time zone,
	CONSTRAINT "original_files_workspace_id_id_pk" PRIMARY KEY("workspace_id","id")
);--> statement-breakpoint
-- The row outlives its document, however the document goes: it says which object to remove. For the
-- same reason nothing ties it to the workspace.
ALTER TABLE "original_files" ADD CONSTRAINT "original_files_document_fk" FOREIGN KEY ("workspace_id","document_id") REFERENCES "public"."documents"("workspace_id","id") ON DELETE SET NULL ("document_id") ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "original_files_document" ON "original_files" USING btree ("workspace_id","document_id");--> statement-breakpoint
CREATE INDEX "original_files_left_over" ON "original_files" USING btree ("created_at") WHERE document_id IS NULL;--> statement-breakpoint
ALTER TABLE "original_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "original_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "original_files_workspace_isolation" ON "original_files"
  USING      (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));--> statement-breakpoint
-- The worker removes the files that were left over in every workspace.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker') THEN
    CREATE POLICY "original_files_worker_cross_workspace" ON "original_files" TO rag_worker USING (true) WITH CHECK (true);
  END IF;
END $$;
