-- A second file with the same text is a document of its own (#546), so the hash is no longer unique.
DROP INDEX "documents_collection_sha256_unique";--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "text_sha256" text;--> statement-breakpoint
CREATE INDEX "documents_same_text" ON "documents" USING btree ("collection_id",(coalesce(text_sha256, sha256_hash)),"created_at","id") WHERE sha256_hash <> '' AND source_type <> 'wiki';
