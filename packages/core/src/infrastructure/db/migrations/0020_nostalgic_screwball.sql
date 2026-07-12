CREATE TABLE "graph_community_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text DEFAULT 'default' NOT NULL,
	"collection_id" text NOT NULL,
	"report_sha" text NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"full_content" text NOT NULL,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"embedding" vector(1536),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "graph_community_reports" ADD CONSTRAINT "graph_community_reports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "graph_community_reports_scope_sha" ON "graph_community_reports" USING btree ("workspace_id","collection_id","report_sha");--> statement-breakpoint
CREATE INDEX "graph_community_reports_workspace_id" ON "graph_community_reports" USING btree ("workspace_id");