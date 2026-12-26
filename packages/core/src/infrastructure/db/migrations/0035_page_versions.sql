ALTER TABLE "document_contents" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "document_contents" ADD COLUMN "okf" jsonb;--> statement-breakpoint
ALTER TABLE "document_contents" ADD COLUMN "author_kind" text;--> statement-breakpoint
ALTER TABLE "document_contents" ADD COLUMN "author_id" text;--> statement-breakpoint
ALTER TABLE "document_contents" ADD COLUMN "editing_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "document_contents" ADD CONSTRAINT "document_contents_author" CHECK ((author_kind IS NULL AND author_id IS NULL) OR (author_kind IN ('user', 'api_key', 'agent') AND author_id IS NOT NULL));