# Phase 3 Code Review Findings — LoopScaleRag

**Date:** 2026-06-11
**Reviewer:** code-reviewer (Phase 3)
**Scope:** packages/api/src/ (all handlers, worker, auth, stores, middleware) + packages/core/src/domain/ (pipeline, retrievers, embedders, LLM providers)

## Summary

| Severity | Count |
|----------|-------|
| critical | 0 |
| high | 1 |
| medium | 7 |
| low | 7 |
| info | 1 |
| **Total** | **16** |

## Blocking Findings (1)

### HIGH: PUT /v1/documents/:id/url fetches without pinned DNS (SSRF TOCTOU)

**File:** `packages/api/src/server/handlers/documents.ts:621`
**Category:** security

POST /v1/documents/url correctly uses `assertPublicUrlPinned` + `fetchWithPinnedDns` to prevent DNS rebinding. However, PUT /v1/documents/:id/url calls `assertPublicUrlPinned` at line 590 but the default fetcher at line 621 uses plain `fetch(url)` instead of `fetchWithPinnedDns(pinned)`. The pinned IP is resolved and validated but then discarded — the actual fetch re-resolves DNS, reopening the TOCTOU DNS rebinding window (OWASP A10).

**Remediation:** Use `fetchWithPinnedDns(pinnedResult)` in the default fetcher, mirroring POST /v1/documents/url at line 335.

## Non-blocking Findings (15)

### MEDIUM: readJsonBody returns {} as T bypassing validation (contract)
**File:** `packages/api/src/server/handlers/_internal/helpers.ts:20`

On parse failure, returns `{} as T` — callers like PATCH /documents and POST /collections pass the empty object directly to repositories without Zod validation. Malformed input silently degrades instead of producing 400/422.

### MEDIUM: PATCH /v1/documents/:id lacks Zod validation (contract)
**File:** `packages/api/src/server/handlers/documents.ts:386`

Body is forwarded to repository.update() without schema validation. Arbitrary fields can be written. Compare: webhooks PATCH validates with Zod.

### MEDIUM: POST /v1/collections lacks Zod validation (contract)
**File:** `packages/api/src/server/handlers/collections.ts:85`

Same pattern as documents PATCH. File header acknowledges: "Body parsing is lax (slice minimo)."

### MEDIUM: Rate limiter Map grows unbounded (performance)
**File:** `packages/api/src/server/middleware/rate-limit.ts:22`

Map<string, WindowEntry> has no eviction. Under traffic from many unique IPs, memory grows without bound. The token-bucket has a TODO(EC-LRU) for the same pattern.

### MEDIUM: GET /v1/documents loads all rows before paginating (performance)
**File:** `packages/api/src/server/handlers/documents.ts:368`

repository.list() loads ALL documents then applies offset/limit with Array.slice(). For collections with large documents (raw_content in metadata), this loads multi-MB per doc into memory before discarding most.

### MEDIUM: Webhook enqueuer sends job with empty delivery_id on failure (error_handling)
**File:** `packages/api/src/server/_internal/webhook-enqueuer.ts:67`

When recordDelivery throws, the job is sent with empty delivery_id. The delivery worker uses this for markDelivered/markFailed, producing no-op updates.

### MEDIUM: isInfraRetrieverError classifies by message substring (contract)
**File:** `packages/api/src/server/_internal/handler-errors.ts:42`

Fragile coupling: error classification depends on message.includes() text. If lib changes wording, infra errors silently become client 422 instead of 503.

### MEDIUM: NonRetriableDeliveryError not recognized by pg-boss (error_handling)
**File:** `packages/api/src/server/_internal/webhook-delivery-worker.ts:62`

pg-boss v10 has no mechanism to signal non-retriable failures. Throwing any error triggers the retry policy. A 4xx webhook response is retried 5 times before exhaustion.

### MEDIUM: PUT /v1/documents/:id/raw has read-modify-write race (concurrency)
**File:** `packages/api/src/server/handlers/documents.ts:562`

get + deleteChunks + update + enqueue without transaction. Concurrent PUTs produce duplicate ingest jobs.

### MEDIUM: Document summary vulnerable to prompt injection (security)
**File:** `packages/api/src/server/handlers/documents-content.ts:75`

Document content containing `</document>` can break XML delimiter boundary. pipeline.answer() retrieval expands blast radius. OWASP LLM01.

### LOW: DELETE handler silently catches cancel error (error_handling)
**File:** `packages/api/src/server/handlers/documents.ts:410`

Empty catch block despite comment saying "log + continue."

### LOW: MAX_RAW_CONTENT_BYTES parsed without NaN guard (error_handling)
**File:** `packages/api/src/server/handlers/documents.ts:75`

Number(env_var) without NaN check. NaN disables body size cap entirely.

### LOW: webhooks.ts duplicates readJsonBody helper (code / DRY)
**File:** `packages/api/src/server/handlers/webhooks.ts:29`

### LOW: emitCollectionEvent has empty catch block (error_handling)
**File:** `packages/api/src/server/handlers/collections.ts:55`

### LOW: fetchWithPinnedDns casts headers unsafely (contract)
**File:** `packages/api/src/server/lib/url-safety.ts:219`

### LOW: redactCredentialKeys only masks top-level keys (security)
**File:** `packages/api/src/worker.ts:424`

### LOW: Retry endpoint bypasses state machine (contract)
**File:** `packages/api/src/server/handlers/documents.ts:447`

### LOW: Auth middleware reads env on every request (performance)
**File:** `packages/api/src/server/auth/middleware.ts:37`

### LOW: Magic literal 500ms in worker poll interval (magic_number)
**File:** `packages/api/src/worker.ts:214`

### LOW: Empty collection field in webhook payload (contract)
**File:** `packages/api/src/server/_internal/webhook-delivery-writer.ts:65`

### INFO: executeWithBackoff uses Math.random (non-deterministic tests)
**File:** `packages/core/src/domain/embedders/_internal/execute-with-backoff.ts:62`

## Positive Observations

1. **SSRF defense in POST /url is thorough.** The assertPublicUrlPinned + fetchWithPinnedDns pattern with IPv4-mapped IPv6 handling and DNS pinning is well-implemented.

2. **Worker concurrency model is well-designed.** Per-job AbortController, per-stage status re-fetch, polling re-entrancy guard, and clearInterval in finally — all defensive patterns that close real race windows.

3. **Webhook HMAC signing is solid.** Constant-time comparison, length guard before timingSafeEqual, replay window with Math.abs for both directions, hex validation before Buffer.from. Follows OWASP best practices.

4. **Error hierarchy is disciplined.** Domain errors (LoaderError, ChunkerError, EmbedderError, RetrieverError, PipelineError, LlmProviderError) are properly propagated through layers with cause preservation.

5. **SQL injection prevention.** The filter-composer parameterizes metadata keys via ParamBuilder, preventing injection through caller-controlled key strings. The build-retrieve-sql uses placeholder-based SQL composition.

6. **Token bucket with maxWaitMs cap** prevents unbounded sleep under misconfiguration.

7. **Bearer auth uses timingSafeEqual** with length check before comparison — correct constant-time authentication.

## Files Inspected

All 43 API source files + 6 core domain files were read and analyzed during this review.
