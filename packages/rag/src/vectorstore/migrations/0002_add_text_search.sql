-- R2.1 hybrid retrieval: add tsvector column + GIN index for FTS.
-- Generated column auto-populates from chunks.text on INSERT/UPDATE.
ALTER TABLE chunks
  ADD COLUMN text_search tsvector
  GENERATED ALWAYS AS (to_tsvector('english', text)) STORED;

CREATE INDEX chunks_text_search_idx ON chunks USING GIN (text_search);
