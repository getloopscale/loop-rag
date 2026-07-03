-- M10 (retrieval-parity-pack) — record the two activated retrieval knobs on the
-- analytics query_events table. Additive + nullable: existing rows + existing
-- callers are unaffected (a missing knob records NULL).
ALTER TABLE "query_events" ADD COLUMN IF NOT EXISTS "recency_bias" boolean;
ALTER TABLE "query_events" ADD COLUMN IF NOT EXISTS "max_chunks_per_document" integer;
