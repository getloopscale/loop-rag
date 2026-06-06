# SEPA — Iteration 3 (resumed) / Task T0.2 / Phase PRE-RED

**MODE:** TIGHT (abbreviated — T0.x are infrastructure smoke gates per SEPA initial brief)
**Verdict:** PROCEED with HNSW preservation caveat

## Plan recap
- T0.2: Apply T1.2 schema additions to live pgvector via db:push (smoke gate; no Files-to-edit; depends on T1.2 commit).

## Findings
- INFO — T0.2 is preflight smoke gate per initial brief (no TDD shape).
- MAJOR — drizzle-kit push proposes destructive change: DROP INDEX `embeddings_vector_hnsw` because HNSW is created out-of-band via `ensureHnswIndex(pool)` helper from R1.4 (not declared in schema.ts pgvector custom type). drizzle-kit considers the live idx "extra" and wants to drop it. Dropping breaks R1.4 vector retrieval until recreated. RECOMMEND: apply additive changes via direct psql instead (CREATE TABLE IF NOT EXISTS + ALTER ADD COLUMN IF NOT EXISTS) to preserve HNSW. Idempotent — safe to re-run.
- INFO — Plan defect #2 from T1.2: idx-name mismatch L257 (`documents_sha256_hash_unique`) vs L636 (`documents_collection_sha256_unique`). T0.2 verification uses T4.2 consumer name (live-DB ground truth).

## Recommended action
- Apply additive SQL directly via psql BEGIN/COMMIT block: 2 ALTER TABLE ADD COLUMN IF NOT EXISTS, 2 CREATE UNIQUE INDEX IF NOT EXISTS, 2 CREATE TABLE IF NOT EXISTS (document_checkpoints + collection_quotas) with 1 CREATE UNIQUE INDEX IF NOT EXISTS on (doc_id, stage_name).
- Verify all 5 invariants post-apply: (1) sha256_hash + idempotency_key columns; (2) document_checkpoints exists with 4 cols + FK cascade; (3) collection_quotas exists with typed limit columns + FK cascade; (4) documents_collection_sha256_unique idx present (T4.2 name); (5) embeddings_vector_hnsw STILL present (HNSW preservation).
