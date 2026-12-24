-- The hidden page that keeps an empty wiki folder visible has no passages since #381. This drops
-- the ones stored before, which a search still returned and an answer still cited. Their
-- embeddings go with them.
--
-- FORCE is lifted for this transaction, as in 0029: with it the table owner sees no row without a
-- workspace in the session, and the statements below would change nothing and report success.
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chunks" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
DELETE FROM "chunks" USING "documents"
 WHERE "chunks"."document_id" = "documents"."id"
   AND "documents"."source_type" = 'wiki'
   AND "documents"."name" ~ '(^|/)\.keep$';--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chunks" FORCE ROW LEVEL SECURITY;
