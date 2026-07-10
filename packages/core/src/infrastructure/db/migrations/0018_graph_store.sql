CREATE TABLE "graph_edges" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text DEFAULT 'default' NOT NULL,
	"collection_id" text NOT NULL,
	"src_entity_id" text NOT NULL,
	"dst_entity_id" text NOT NULL,
	"weight" integer DEFAULT 1 NOT NULL,
	"source_chunk_ids" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "graph_entities" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text DEFAULT 'default' NOT NULL,
	"collection_id" text NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"type" text DEFAULT 'entity' NOT NULL,
	"embedding" vector(1536),
	"mention_count" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "graph_edges" ADD CONSTRAINT "graph_edges_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "graph_edges" ADD CONSTRAINT "graph_edges_src_entity_id_graph_entities_id_fk" FOREIGN KEY ("src_entity_id") REFERENCES "public"."graph_entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "graph_edges" ADD CONSTRAINT "graph_edges_dst_entity_id_graph_entities_id_fk" FOREIGN KEY ("dst_entity_id") REFERENCES "public"."graph_entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "graph_entities" ADD CONSTRAINT "graph_entities_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "graph_edges_scope_pair" ON "graph_edges" USING btree ("workspace_id","collection_id","src_entity_id","dst_entity_id");--> statement-breakpoint
CREATE INDEX "graph_edges_workspace_src" ON "graph_edges" USING btree ("workspace_id","src_entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "graph_entities_scope_normalized_name" ON "graph_entities" USING btree ("workspace_id","collection_id","normalized_name");--> statement-breakpoint
CREATE INDEX "graph_entities_workspace_id" ON "graph_entities" USING btree ("workspace_id");