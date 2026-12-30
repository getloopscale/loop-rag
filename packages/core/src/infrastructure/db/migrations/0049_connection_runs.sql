CREATE TABLE "connection_items" (
	"connection_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"external_id" text NOT NULL,
	"name" text NOT NULL,
	"mime_type" text NOT NULL,
	"source_version" text,
	"failure" jsonb,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connection_items_pkey" PRIMARY KEY("connection_id","external_id")
);
--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "sync_interval_minutes" integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "next_sync_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "last_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "last_listed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "failure" jsonb;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "item_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "failed_item_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "sync_run_id" text;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "sync_lease_until" timestamp with time zone;--> statement-breakpoint
-- The foreign key below needs it.
ALTER TABLE "connections" ADD CONSTRAINT "connections_workspace_id_id_unique" UNIQUE("workspace_id","id");--> statement-breakpoint
ALTER TABLE "connection_items" ADD CONSTRAINT "connection_items_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connection_items_failed" ON "connection_items" USING btree ("connection_id","external_id") WHERE "connection_items"."failure" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "connection_items_external_id" ON "connection_items" USING btree ("workspace_id","external_id");--> statement-breakpoint
CREATE INDEX "connections_due" ON "connections" USING btree ("next_sync_at");--> statement-breakpoint
-- What is already there: the documents of a collection with one connection of that provider are of that connection.
ALTER TABLE "connections" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "connection_items" ("connection_id", "workspace_id", "external_id", "name", "mime_type", "seen_at")
SELECT c."id", c."workspace_id", d."external_id", min(d."name"), 'text/plain', c."updated_at"
  FROM "connections" c
  JOIN "documents" d ON d."workspace_id" = c."workspace_id" AND d."collection_id" = c."collection_id"
   AND d."metadata"->>'connector' = c."provider_id" AND d."external_id" IS NOT NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM "connections" other
    WHERE other."collection_id" = c."collection_id" AND other."provider_id" = c."provider_id" AND other."id" <> c."id")
 GROUP BY c."id", c."workspace_id", d."external_id", c."updated_at";--> statement-breakpoint
-- The first runs are spread over the hour, so they do not all start with the release.
UPDATE "connections" c
   SET "next_sync_at" = now() + random() * interval '1 hour',
       "item_count" = (SELECT count(*) FROM "connection_items" i WHERE i."connection_id" = c."id");--> statement-breakpoint
ALTER TABLE "connections" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "connection_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "connection_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "connection_items_workspace_isolation" ON "connection_items"
  USING      (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rag_worker') THEN
    CREATE POLICY "connection_items_worker_cross_workspace" ON "connection_items" TO rag_worker USING (true) WITH CHECK (true);
  END IF;
END $$;
