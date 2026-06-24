ALTER TABLE "query_events" ADD COLUMN "cache_hit" boolean;--> statement-breakpoint
ALTER TABLE "query_events" ADD COLUMN "saved_latency_ms" integer;