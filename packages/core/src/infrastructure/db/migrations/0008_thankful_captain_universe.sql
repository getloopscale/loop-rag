CREATE TABLE "cache_entries" (
	"workspace_id" text NOT NULL,
	"namespace" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cache_entries_workspace_id_namespace_key_pk" PRIMARY KEY("workspace_id","namespace","key")
);
--> statement-breakpoint
ALTER TABLE "collections" ADD COLUMN "cache_epoch" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "cache_entries_expires" ON "cache_entries" USING btree ("expires_at");