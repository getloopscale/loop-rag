CREATE TABLE "ingest_events" (
	"id" text PRIMARY KEY NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" text DEFAULT 'default' NOT NULL,
	"collection_id" text,
	"ingest_mode" text NOT NULL,
	"mime" text,
	"chunk_count" integer NOT NULL,
	"latency_ms" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ingest_events" ADD CONSTRAINT "ingest_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingest_events_ws_time" ON "ingest_events" USING btree ("workspace_id","occurred_at");