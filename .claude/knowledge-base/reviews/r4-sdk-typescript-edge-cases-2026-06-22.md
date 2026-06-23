# Edge Case Review — r4-sdk-typescript

Date: 2026-06-22
Tasks analyzed: 7 (T1.1–T1.4, T2.1–T2.2, T3.1, T4.1–T4.2)
Edge cases found: 7 (MUST FIX: 3, SHOULD TEST: 3, DOCUMENT: 1)

## MUST FIX

### EC-1: `baseURL` + route path double `/v1` prefix
- **Affected task:** T1.1, T1.3, T2.2
- **Family:** Format / Boundary
- **Scenario:** T1.1's example normalizes `baseURL: 'http://h/v1/'` → `http://h/v1`, while `routes.ts` paths are `/v1/collections`. `request()` joins `baseURL + path` → `http://h/v1/v1/collections` — a double `/v1`, every call 404s.
- **Impact:** every request hits the wrong URL; the whole SDK is non-functional against a real server.
- **Suggested fix:** define `DEFAULT_BASE_URL` as the **host root** (no `/v1`); route paths carry `/v1/...`. Update T1.1 example to `baseURL: 'http://h'` (or host with no version segment) and state the invariant: baseURL is the origin, paths include the `/v1` version prefix.

### EC-2: `POST /v1/documents` is multipart file upload, not JSON
- **Affected task:** T1.3, T2.2
- **Family:** Format
- **Scenario:** `request()` always `JSON.stringify(body)` + `Content-Type: application/json`. The `POST /v1/documents` route accepts a **multipart** file upload (per the API surface). Sending JSON breaks file ingest; also setting `Content-Type` manually on a `FormData` body breaks the multipart boundary.
- **Impact:** `documents.create({ file })` (file-upload variant) cannot work; a core ingest path is broken.
- **Suggested fix:** in `request()`, when `body instanceof FormData`, skip `JSON.stringify` AND do NOT set `Content-Type` (let `fetch` set the boundary); `documents` resource's file-upload method passes a `FormData`.

### EC-3: `answers.stream()` must check `res.ok` before reading the body
- **Affected task:** T3.1
- **Family:** State / Format
- **Scenario:** T3.1 pseudo-code starts at `res.body.getReader()`. But a pre-stream failure (401 auth, 422 validation, 429) returns a **JSON error with a non-2xx status**, not an SSE stream. Reading it as SSE yields garbage instead of a typed error.
- **Impact:** `stream()` on an auth/validation failure throws an opaque parse error instead of `AuthenticationError`/`UnprocessableEntityError`.
- **Suggested fix:** in `stream()`, after `fetch` resolves, `if (!res.ok) throw errorFromResponse(res.status, await safeJson(res), res.headers)` BEFORE calling `getReader()` (mirror `request()`'s non-2xx path).

## SHOULD TEST

### EC-4: query param serialization omits `undefined` and handles arrays
- **Affected task:** T1.3
- **Suggested test:** `test_request_omits_undefined_query_params()` — `get('/x', {query:{limit:undefined, cursor:'c'}})` produces `?cursor=c` (no `limit=undefined`); and `test_request_serializes_array_query()` if any route takes repeated params — assert the chosen encoding.

### EC-5: non-idempotent POSTs (`retrievals`/`answers`) must NOT retry by default
- **Affected task:** T1.4, T2.2
- **Suggested test:** `test_retrievals_create_does_not_retry_on_503()` — a 503 on `POST /v1/retrievals` throws immediately (no retry), proving the idempotency gate from D4 is wired correctly per-resource (only GET + 202-async ingest POSTs retry).

### EC-6: streaming response with a null/empty body
- **Affected task:** T3.1
- **Suggested test:** `test_stream_handles_null_body()` — a 200 with `res.body === null` (or immediately-closed stream) terminates the iteration cleanly without throwing a `TypeError` on `getReader()`.

## DOCUMENT

### EC-7: streaming retries only the initial connect, never mid-stream
- **Affected task:** T3.1, T1.4
- **Accepted risk:** Once an SSE stream has started (200 + first byte), a mid-stream failure cannot be transparently retried (deltas already delivered). v1 decision: the unary `request()` path retries; `answers.stream()` does NOT wrap the read loop in retry. A pre-200 failure surfaces as a typed error (EC-3) which the caller may retry by re-invoking `stream()`. Documented so no one expects automatic mid-stream resumption.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 1 | 1 (EC-1 shared) | 0 | 0 |
| T1.3 | 3 | 2 (EC-1,EC-2 shared) | 1 (EC-4) | 0 |
| T1.4 | 1 | 0 | 1 (EC-5) | 0 |
| T2.2 | 2 | 2 (EC-1,EC-2 shared) | 1 (EC-5 shared) | 0 |
| T3.1 | 3 | 1 (EC-3) | 1 (EC-6) | 1 (EC-7) |
| Others | 0 | 0 | 0 | 0 |

**Verdict:** PLAN NEEDS ADJUSTMENT (3 MUST FIX — absorbed into v1.1 below)
