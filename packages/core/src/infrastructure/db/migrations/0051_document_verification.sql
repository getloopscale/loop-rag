ALTER TABLE "document_contents" ADD COLUMN "reason" jsonb;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "owner_id" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "verified_by" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "verified_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_verification_is_whole" CHECK (num_nulls("documents"."verified_by", "documents"."verified_at", "documents"."verified_until") IN (0, 3));