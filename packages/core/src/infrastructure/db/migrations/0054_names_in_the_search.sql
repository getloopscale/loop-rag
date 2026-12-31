-- The words of a passage are found with the name of its document and the sections above it too. A ticket
-- whose key is only in its name was not found by that key.
--
-- Every passage is written again inside this migration, and writes to `chunks` wait meanwhile.
-- The words of the text come first, so that the ones of a sentence keep their distance from each other.
CREATE FUNCTION "looprag_passage_vector"("content" text, "document_name" text, "section" text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  -- PostgreSQL reads "ABC-123.pdf" as the name of a file, one word. The second time it has its parts.
  SELECT looprag_search_vector(content) ||
         looprag_search_vector(concat_ws(' ', document_name, translate(document_name, './_\', '    '), section))
$$;--> statement-breakpoint
DROP TRIGGER "chunks_write_search_vector" ON "chunks";--> statement-breakpoint
-- The owner of the tables is under their policies too, and this crosses every workspace.
ALTER TABLE "chunks" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Without the trigger, because the words of the text are already there and they are what takes long to find.
UPDATE "chunks" c SET "text_search" = c.text_search || looprag_passage_vector('', d.name, c.section_title)
  FROM "documents" d WHERE d.id = c.document_id;--> statement-breakpoint
ALTER TABLE "chunks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "looprag_write_search_vector"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.text_search := looprag_passage_vector(
    NEW.text, (SELECT d.name FROM documents d WHERE d.id = NEW.document_id), NEW.section_title);
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "chunks_write_search_vector"
  BEFORE INSERT OR UPDATE OF "text", "section_title", "text_search" ON "chunks"
  FOR EACH ROW EXECUTE FUNCTION "looprag_write_search_vector"();--> statement-breakpoint
CREATE FUNCTION "looprag_follow_document_name"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Any value does: the trigger of `chunks` writes the right one.
  UPDATE chunks SET text_search = NULL WHERE document_id = NEW.id;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER "documents_name_in_the_search" AFTER UPDATE OF "name" ON "documents"
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name)
  EXECUTE FUNCTION "looprag_follow_document_name"();
