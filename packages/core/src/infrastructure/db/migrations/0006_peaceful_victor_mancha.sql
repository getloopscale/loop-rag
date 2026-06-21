CREATE TABLE "elements" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL,
	"collection_id" text NOT NULL,
	"index" integer NOT NULL,
	"kind" text NOT NULL,
	"text" text,
	"location" jsonb NOT NULL,
	"extra" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "elements" ADD CONSTRAINT "elements_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "elements_document_id_index" ON "elements" USING btree ("document_id","index");