-- A generated column is not in a dump, so `pg_restore` computed the words of every passage again, in the one
-- process that copies `chunks`: hours for a large base (#456). As a plain column it is copied like the
-- others, and the trigger only exists after the data is back. The values stay as they are.
ALTER TABLE "chunks" ALTER COLUMN "text_search" DROP EXPRESSION;--> statement-breakpoint
CREATE FUNCTION "looprag_write_search_vector"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.text_search := looprag_search_vector(NEW.text);
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER "chunks_write_search_vector"
  BEFORE INSERT OR UPDATE OF "text", "text_search" ON "chunks"
  FOR EACH ROW EXECUTE FUNCTION "looprag_write_search_vector"();
