CREATE TABLE "collection_quotas" (
	"collection_id" text PRIMARY KEY NOT NULL,
	"monthly_doc_count_limit" integer,
	"monthly_storage_gb_limit" integer,
	"monthly_embed_usd_limit" numeric,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_checkpoints" (
	"doc_id" text NOT NULL,
	"stage_name" text NOT NULL,
	"output_ref" text,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "sha256_hash" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "collection_quotas" ADD CONSTRAINT "collection_quotas_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_checkpoints" ADD CONSTRAINT "document_checkpoints_doc_id_documents_id_fk" FOREIGN KEY ("doc_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "document_checkpoints_doc_stage" ON "document_checkpoints" USING btree ("doc_id","stage_name");--> statement-breakpoint
CREATE UNIQUE INDEX "documents_collection_sha256_unique" ON "documents" USING btree ("collection_id","sha256_hash") WHERE sha256_hash != '';--> statement-breakpoint
CREATE UNIQUE INDEX "documents_collection_idempotency_unique" ON "documents" USING btree ("collection_id","idempotency_key") WHERE idempotency_key IS NOT NULL;