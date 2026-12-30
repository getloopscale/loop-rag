CREATE TABLE "asked_questions" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"question" text NOT NULL,
	"question_key" text NOT NULL,
	"asked_by" text,
	"collection_ids" text[] NOT NULL,
	"outcome" text NOT NULL,
	"answer" text NOT NULL,
	"document_ids" text[] NOT NULL,
	"helpful" boolean,
	"rated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "question_settings" (
	"workspace_id" text PRIMARY KEY NOT NULL,
	"retention_days" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "asked_questions" ADD CONSTRAINT "asked_questions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_settings" ADD CONSTRAINT "question_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asked_questions_unanswered" ON "asked_questions" USING btree ("workspace_id","created_at") WHERE "asked_questions"."outcome" = 'no_evidence';--> statement-breakpoint
CREATE INDEX "asked_questions_rated" ON "asked_questions" USING btree ("workspace_id","rated_at") WHERE "asked_questions"."rated_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "asked_questions_created" ON "asked_questions" USING btree ("created_at");--> statement-breakpoint
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['asked_questions', 'question_settings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', target);
    EXECUTE format($f$
      CREATE POLICY %I ON %I
        USING      (workspace_id = current_setting('app.workspace_id', true))
        WITH CHECK (workspace_id = current_setting('app.workspace_id', true))
    $f$, target || '_workspace_isolation', target);
    -- The worker removes the old questions of every workspace.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker') THEN
      EXECUTE format('CREATE POLICY %I ON %I TO rag_worker USING (true) WITH CHECK (true)',
                     target || '_worker_cross_workspace', target);
    END IF;
  END LOOP;
END $$;
