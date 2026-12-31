-- The files that wait for the worker to read them with OCR, when no storage is set (#540). The row of
-- the file is in `original_files`, and its bytes go with it.
CREATE TABLE "waiting_file_contents" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	CONSTRAINT "waiting_file_contents_workspace_id_id_pk" PRIMARY KEY("workspace_id","id")
);--> statement-breakpoint
ALTER TABLE "waiting_file_contents" ADD CONSTRAINT "waiting_file_contents_file_fk" FOREIGN KEY ("workspace_id","id") REFERENCES "public"."original_files"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Pictures and PDFs are already compressed.
ALTER TABLE "waiting_file_contents" ALTER COLUMN "bytes" SET STORAGE EXTERNAL;--> statement-breakpoint
ALTER TABLE "waiting_file_contents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "waiting_file_contents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "waiting_file_contents_workspace_isolation" ON "waiting_file_contents"
  USING      (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));--> statement-breakpoint
-- The worker reads the files of every workspace.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker') THEN
    CREATE POLICY "waiting_file_contents_worker_cross_workspace" ON "waiting_file_contents" TO rag_worker USING (true) WITH CHECK (true);
  END IF;
END $$;
