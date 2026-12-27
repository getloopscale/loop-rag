-- The trash (#345): a deleted page or collection keeps its rows for 30 days, with the time of the
-- deletion. A collection in the trash leaves its name free, so the two unique indexes skip it.
-- The previous release does not know the column: back on it, what is in the trash shows again.
DROP INDEX "collections_one_default";--> statement-breakpoint
DROP INDEX "collections_workspace_name";--> statement-breakpoint
ALTER TABLE "collections" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "documents_trash" ON "documents" USING btree ("workspace_id","deleted_at","id") WHERE deleted_at IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "collections_one_default" ON "collections" USING btree ("workspace_id","is_default") WHERE is_default = true AND deleted_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "collections_workspace_name" ON "collections" USING btree ("workspace_id","name") WHERE deleted_at IS NULL;