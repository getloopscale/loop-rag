-- The words of a passage are found inside its workspace. Before, a search read every passage of the
-- workspace, because PostgreSQL applies the row policy of `chunks` before it looks at the words.
--
-- The index is built inside this migration. Writes to `chunks` wait meanwhile.
CREATE EXTENSION IF NOT EXISTS btree_gin;--> statement-breakpoint
-- `|| ''` is on purpose: no other index can answer that condition. With the plain column the planner
-- may pick the one of `chunks_workspace_id_id_unique` and read the whole workspace again.
CREATE INDEX "chunks_workspace_words" ON "chunks" USING GIN (("workspace_id" || ''), "text_search");--> statement-breakpoint
DROP INDEX "chunks_text_search_idx";--> statement-breakpoint
-- The function below runs as the owner of the tables, and the owner obeys the row policies too.
-- The API refuses to start with that role.
CREATE POLICY "chunks_owner_reads" ON "chunks" FOR SELECT TO CURRENT_USER USING (true);--> statement-breakpoint
-- The passages of the workspace of this session that have the words. For any other workspace, or in a
-- session without one, it finds nothing. Only who is logged in as the owner may ask for any of them.
-- `ROWS 10` makes who calls it take each passage by its id. With the default of 1000 the planner may
-- find it cheaper to read the whole workspace.
CREATE FUNCTION "looprag_passages_with"("asked" tsquery, "workspace" text) RETURNS TABLE ("id" text)
LANGUAGE sql STABLE SECURITY DEFINER ROWS 10 SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.id FROM public.chunks c
   WHERE c.workspace_id || '' = workspace AND c.text_search @@ asked
     AND (workspace = current_setting('app.workspace_id', true) OR session_user = current_user)
$$;--> statement-breakpoint
-- `reconcileRoleGrants` gives it to the two roles of the service.
REVOKE ALL ON FUNCTION "looprag_passages_with"(tsquery, text) FROM PUBLIC;
