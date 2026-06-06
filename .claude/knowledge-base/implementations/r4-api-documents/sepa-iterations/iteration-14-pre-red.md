# SEPA — Iteration 14 (resumed) / Task T4.2 / Phase PRE-RED

**MODE:** TIGHT (self-SEPA — biggest task in slice; scope-tight MVP per plan ≥6 endpoints)
**Verdict:** PROCEED with explicit deferrals

## Scope (MVP-tight per plan "6+ endpoints")
**6 endpoints shipped:**
1. POST `/v1/documents/raw` — sha256 → checkContentHash → INSERT (EC-2 race-catch) → enqueue
2. POST `/v1/documents/url` — assertPublicUrl (EC-1) → fetch → same as /raw
3. GET `/v1/documents` (?collection_id=)
4. GET `/v1/documents/:id`
5. PATCH `/v1/documents/:id`
6. DELETE `/v1/documents/:id` — EC-3 status='deleting' + cascade

**1 endpoint DEFERRED:**
- POST `/v1/documents/:id/retry` — requires full T3.3 checkpoint integration (read completed stages + enqueue with skip-state). Backlog: `r4-api-documents-retry-endpoint` follow-up slice OR T5.x extension if context allows.

## EC absorption decisions
- **EC-1 SSRF**: POST /url calls `assertPublicUrl(body.url)` BEFORE fetch; on UrlSafetyError → 422 with `{error, reason, url}` shape per plan line 613.
- **EC-2 race**: POST /raw + /url wrap repo.create() in try/catch; helper `isUniqueViolation(err, idxName)` detects pg error code 23505 + constraint name. On match → re-query via repo.checkContentHash → return 200 cached.
- **EC-3 DELETE**: status transition to 'deleting' BEFORE cascade. `boss.cancel(jobId)` OPTIMIZATION DEFERRED (worker self-aborts on next stage status check per T4.1 EC-3 contract; correctness preserved via state machine, just less optimal cleanup). Backlog: `r4-api-documents-delete-cancel-optimization`.

## Queue dep
- Handlers need queue for `queue.send('ingest_document', {doc_id})`. Per T4.1 + queue.ts, retryLimit:0 lives in `INGEST_SEND_OPTIONS`.
- registerDocumentsRoutes signature: `(app, {repository, queue?, fetcher?})`.
- When queue undefined → POST endpoints return 503 `{error: 'queue_unavailable'}`.
- fetcher dep is optional (default native fetch) — POST /url tests at integration level (T5.1) for happy path; unit tests cover SSRF rejection only.

## Test plan (9 contract tests per plan AC)
1. POST /raw creates doc + 202 status:pending
2. POST /raw idempotent same-content → 200 X-Idempotent:cached
3. POST /raw idempotent via race-recovery (mock 23505) → 200 X-Idempotent:cached-via-race-recovery
4. POST /url EC-1 rejects loopback → 422
5. POST /url EC-1 rejects AWS metadata → 422
6. GET /v1/documents lists; filters by collection_id
7. GET /v1/documents/:id; 404 unknown
8. PATCH updates metadata; 404 unknown
9. DELETE EC-3: transitions to deleting + cascades; 404 unknown

## File changes
- NEW `packages/api/src/server/handlers/documents.ts` (~250 LoC)
- NEW `packages/api/src/server/lib/pg-errors.ts` (~30 LoC) — `isUniqueViolation(err, idxName)` helper for EC-2 detection
- EXTEND `packages/api/src/server/app.ts` — add `queue?: PgBoss` slot + wire registerDocumentsRoutes
- EXTEND `packages/api/tests/contract/documents.contract.test.ts` — add 9 HTTP-level tests (existing 6 repo-level tests stay)

## Watchouts
- Hono c.req.json() throws on bad JSON — readJsonBody wrapper handles
- Plan signature notFound returns `{error: 'collection_not_found'}` — use `'document_not_found'` for /documents endpoints
- isUniqueViolation must check both `err.code === '23505'` AND `err.constraint === 'documents_collection_sha256_unique'` (NOT just code — other unique idxs trigger 23505 too)
- POST /url test with mocked fetcher should also need DNS injection for assertPublicUrl
