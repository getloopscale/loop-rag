CREATE TABLE "query_events" (
	"id" text PRIMARY KEY NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"workspace_id" text DEFAULT 'default' NOT NULL,
	"collection_id" text,
	"operation" text NOT NULL,
	"strategy" text,
	"top_k" integer,
	"rerank" boolean,
	"self_check" boolean,
	"corrective" boolean,
	"result_count" integer NOT NULL,
	"empty_retrieval" boolean NOT NULL,
	"latency_ms" integer NOT NULL,
	"confidence" text,
	"prompt_tokens" integer,
	"completion_tokens" integer,
	"total_tokens" integer
);
--> statement-breakpoint
ALTER TABLE "query_events" ADD CONSTRAINT "query_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "query_events_ws_time" ON "query_events" USING btree ("workspace_id","occurred_at");