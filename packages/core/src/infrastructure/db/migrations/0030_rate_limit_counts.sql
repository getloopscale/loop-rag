CREATE TABLE "rate_limit_counts" (
	"workspace_id" text NOT NULL,
	"caller" text NOT NULL,
	"kind" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "rate_limit_counts_workspace_id_caller_kind_pk" PRIMARY KEY("workspace_id","caller","kind")
);
--> statement-breakpoint
ALTER TABLE "rate_limit_counts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rate_limit_counts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "rate_limit_counts_workspace_isolation" ON "rate_limit_counts"
  USING      (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
