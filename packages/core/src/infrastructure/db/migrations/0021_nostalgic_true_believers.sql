CREATE TABLE "graph_extraction_cache" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text DEFAULT 'default' NOT NULL,
	"collection_id" text NOT NULL,
	"extraction_sha" text NOT NULL,
	"entities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"edges" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tokens" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "graph_extraction_cache" ADD CONSTRAINT "graph_extraction_cache_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "graph_extraction_cache_scope_sha" ON "graph_extraction_cache" USING btree ("workspace_id","collection_id","extraction_sha");--> statement-breakpoint
CREATE INDEX "graph_extraction_cache_workspace_id" ON "graph_extraction_cache" USING btree ("workspace_id");