ALTER TABLE "query_events" ADD COLUMN "query_router_class" text;--> statement-breakpoint
ALTER TABLE "query_events" ADD COLUMN "query_router_fallback" boolean;--> statement-breakpoint
ALTER TABLE "query_events" ADD COLUMN "query_router_fallback_reason" text;