# SEPA — Iteration 16 (resumed) / Task T5.1 / Phase PRE-RED

**MODE:** TIGHT (self-SEPA — Phase 5 opens with integration tests)
**Verdict:** PROCEED with explicit MVP scope reduction

## Scope (8 scenarios — pragmatic MVP)
Plan declares 12 scenarios but several require features deferred to backlogs:

**Shipped (8 scenarios — HTTP→Postgres path against live looprag pgvector):**
1. POST raw → 202 + Postgres INSERT verified via raw SELECT
2. POST raw idempotency cached → 200 X-Idempotent:cached
3. **POST raw concurrent x5 via Promise.all → EC-2 race recovery against REAL `documents_collection_sha256_unique` partial unique idx** (THE critical test)
4. GET list filters by collection_id
5. GET by_id 200 + 404 document_not_found
6. PATCH metadata; 404 unknown
7. DELETE cascades documents row + 404; isCancellable status='deleting' transition observed
8. POST raw without queue → 503 queue_unavailable

**Deferred (4 scenarios — require backlog slices):**
- Scenarios 1+2+9+10 (full worker execution + poll until ready, mode=hi_res, PATCH content re-ingest, DELETE cascades chunks+embeddings) → backlog `r4-api-worker-pipeline-wiring`
- Scenario 5 (mode=hi_res → 422) → could add now (simple 10 LoC handler addition); deferring to keep T5.1 focused
- Scenario 11 (POST /retry) → backlog `r4-api-documents-retry-endpoint`

## Setup
- File: `packages/api/tests/integration/documents-pg.integration.test.ts` (NEW)
- Uses `describeIntegration` + `setupCleanDb` mirror of collections-pg pattern
- Queue: inject a FAKE pg-boss (queue.send + queue.stop) — no real pg-boss roundtrip; E2E worker happy-path covered at T5.2 dogfood
- Database: live looprag pgvector via getPool()
- Existing collections schema: tests insert a parent collection_id first (FK constraint)

## Watchouts
- TRUNCATE CASCADE in setupCleanDb chains documents → checkpoints automatically (FKs from T1.2)
- Tests must seed a collection_id parent OR use existing test fixture
- Concurrent test (#3) is THE EC-2 proof — uses Promise.all + same content → 23505 will fire from real Postgres
- Use real INSERT semantics: sha256_hash sentinel '' was the T1.2 Path 2 fix; unique idx is PARTIAL WHERE sha256_hash != ''
