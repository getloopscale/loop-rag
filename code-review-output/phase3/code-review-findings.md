# Code Review Findings — Phase 3

**Project:** @usetheo/rag (theo-rag monorepo)  
**Date:** 2026-06-10  
**Agent:** code-reviewer  
**Files inspected:** 47 source files (non-test)  
**Total findings registered (this agent):** 23  
**Total findings in DB (phase 3, all agents):** 77  

---

## Severity Summary

| Severity | Count (this agent) | Blocking? |
|----------|-------------------|-----------|
| critical | 0 | - |
| high | 3 | yes |
| medium | 14 | context-dependent |
| low | 6 | no (nit) |

---

## HIGH Findings (Blocking)

### H1. Job payload key mismatch: `document_id` vs `doc_id` in PUT /file re-ingest
- **File:** `packages/api/src/server/handlers/documents-content.ts:132`
- **Category:** contract
- **Impact:** Silent data corruption. User sees 202 but re-ingest never executes because the worker reads `job.data.doc_id` (undefined) and skips the job.
- **Evidence:** `queue.send(JOB_NAMES.INGEST_DOCUMENT, { document_id: id }, ...)` but worker expects `{ doc_id: string }`
- **Fix:** Change `{ document_id: id }` to `{ doc_id: id }`.

### H2. Unguarded JSON.parse of user-supplied metadata in multipart upload
- **File:** `packages/api/src/server/handlers/documents.ts:506`
- **Category:** error_handling
- **Impact:** Malformed metadata JSON in multipart upload causes unhandled SyntaxError -> 500 instead of 422.
- **Evidence:** `JSON.parse(body["metadata"]) as Record<string, unknown>` without try/catch
- **Fix:** Wrap in try/catch, return 422 `invalid_metadata`.

### H3. SSRF TOCTOU: DNS rebinding gap between assertPublicUrl and fetch
- **File:** `packages/api/src/server/lib/url-safety.ts:14`
- **Category:** security
- **Impact:** Attacker with TTL=0 DNS can bypass SSRF guard and reach internal services (OWASP A10).
- **Evidence:** Documented known gap; assertPublicUrl validates DNS but fetch re-resolves.
- **Fix:** Use undici Agent with `connect.lookup` callback to pin validated IP.

---

## MEDIUM Findings

### M1-M4. Silenced errors / empty catch blocks
- `documents.ts:409` — pg-boss cancel error swallowed (no log)
- `documents-content.ts:117` — pg-boss cancel error swallowed (no log)
- `graceful-drain.ts:46` — drain aborts on first drainable throw (pool.end never runs)
- `webhook-enqueuer.ts:67` — sends empty delivery_id when recordDelivery fails

### M5-M6. Missing input validation at API boundaries
- `collections.ts:93` — POST /v1/collections accepts any JSON without validation
- `documents.ts:383` — PATCH /v1/documents accepts status changes that bypass the worker

### M7-M8. Missing pagination
- `documents.ts:368` — GET /v1/documents returns all rows without LIMIT
- `documents-store-pg.ts:128` — list() has no LIMIT clause at DB level

### M9. Unbounded Map growth in rate limiter
- `rate-limit.ts:22` — Map grows monotonically; no eviction of stale entries

### M10. Rate limit key spoofable via X-Forwarded-For
- `rate-limit.ts:79` — uses client-controlled header as rate-limit key

### M11. Module-scope process.env reads bypass DIP
- `documents.ts:74` — MAX_RAW_CONTENT_BYTES read at load time; Number(undefined) = NaN disables cap

### M12. Webhook delivery writer sends empty collection
- `webhook-delivery-writer.ts:65` — collection: "" in webhook payload

### M13. Fragile error classifier uses string matching
- `handler-errors.ts:42` — isInfraRetrieverError relies on error message substrings

### M14. Prompt injection in summary endpoint
- `documents-content.ts:72` — raw document content concatenated into LLM prompt

---

## LOW Findings (Nits)

### L1. Magic literal 1536 defined in 3 files
- `worker-stage-executor.ts:171`, `ingest.ts:37`, `vector-retriever.ts:39` — EMBEDDINGS_DIM should be exported from one canonical location.

### L2. DRY: fetcher closure duplicated 3 times
- `documents.ts:340, 612` and similar in documents-content.ts.

### L3. SRP violation: documents.ts is 643 LoC, 9 handlers
- Consider splitting into ingest/CRUD/retry handler files.

### L4. Token bucket Map grows unbounded
- `token-bucket.ts:68` — acknowledged TODO but no eviction mechanism.

### L5. Shallow credential redaction
- `worker.ts:424` — redactCredentialKeys only handles flat objects.

### L6. readJsonBody returns {} as T
- `documents.ts:122` — unsafe type assertion masks parse failures.

---

## Coverage Notes

47 source files were deep-read and inspected. Coverage focuses on the highest-risk areas:
- All route handlers (8 files)
- Worker and stage executor (2 files)
- Server entry point and app factory (2 files)
- All store implementations (10 files)
- All internal helpers (7 files)
- Auth middleware (3 files)
- Rate limiting middleware (1 file)
- Core pipeline files (3 files)
- Core retriever and embedder (2 files)
- Library helpers (7 files)

The remaining pending files are primarily contract types, barrel exports, test helpers, and configuration files — lower risk for the categories audited.
