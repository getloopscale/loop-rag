CREATE INDEX "documents_workspace_created" ON "documents" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
CREATE INDEX "documents_collection_created" ON "documents" USING btree ("collection_id","workspace_id","created_at","id");--> statement-breakpoint
-- A collection belongs to one workspace, and the planner does not know it. It took the two
-- filters as independent, expected one row where there were fifty, and sorted the whole
-- collection to return one page (#348). ANALYZE fills the statistics now, not at the next autovacuum.
CREATE STATISTICS "documents_workspace_collection" (dependencies) ON "workspace_id", "collection_id" FROM "documents";--> statement-breakpoint
ANALYZE "documents";
