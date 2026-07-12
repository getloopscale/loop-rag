CREATE TABLE "graph_communities" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text DEFAULT 'default' NOT NULL,
	"collection_id" text NOT NULL,
	"community_key" text NOT NULL,
	"level" integer NOT NULL,
	"parent_key" text,
	"size" integer DEFAULT 0 NOT NULL,
	"source_chunk_ids" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"summary" text,
	"embedding" vector(1536),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "graph_community_members" (
	"community_id" text NOT NULL,
	"entity_id" text NOT NULL,
	"workspace_id" text DEFAULT 'default' NOT NULL,
	"collection_id" text NOT NULL,
	CONSTRAINT "graph_community_members_community_id_entity_id_pk" PRIMARY KEY("community_id","entity_id")
);
--> statement-breakpoint
ALTER TABLE "graph_communities" ADD CONSTRAINT "graph_communities_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "graph_community_members" ADD CONSTRAINT "graph_community_members_community_id_graph_communities_id_fk" FOREIGN KEY ("community_id") REFERENCES "public"."graph_communities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "graph_community_members" ADD CONSTRAINT "graph_community_members_entity_id_graph_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."graph_entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "graph_communities_scope_key" ON "graph_communities" USING btree ("workspace_id","collection_id","level","community_key");--> statement-breakpoint
CREATE INDEX "graph_communities_workspace_id" ON "graph_communities" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "graph_community_members_workspace_entity" ON "graph_community_members" USING btree ("workspace_id","entity_id");