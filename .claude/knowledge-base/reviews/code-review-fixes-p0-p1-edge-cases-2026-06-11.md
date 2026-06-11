# Edge Case Review — code-review-fixes-p0-p1

Date: 2026-06-11
Tasks analyzed: 8
Edge cases found: 7 (MUST FIX: 2, SHOULD TEST: 3, DOCUMENT: 2)

## MUST FIX

### EC-1: Pagination store interface change breaks in-memory implementation
- **Affected task:** T1.3
- **Family:** Boundary / State
- **Scenario:** The plan changes `list()` in `collections-store-pg.ts` and `documents-store.ts` to accept `limit`/`offset` params. But both stores have DUAL implementations: a Postgres implementation AND an in-memory implementation (for contract tests). The in-memory `list()` method at `collections-store.ts:110` also needs the pagination signature change, otherwise contract tests that use the in-memory store will fail when the handler passes pagination params.
- **Impact:** Contract tests break because the handler sends `{ limit, offset }` but the in-memory store's `list()` ignores them.
- **Suggested fix:** Add `collections-store.ts` and `documents-store.ts` (the interface + in-memory impl files) to T1.3's "Files to edit" list. Update the `list()` interface and both implementations.

### EC-2: Pagination breaks existing contract tests that assert exact response shape
- **Affected task:** T1.3
- **Family:** State
- **Scenario:** Existing contract tests like `GET /v1/documents returns all documents` assert the response body is an array. After pagination, the response shape may change (e.g., `{ data: [...], total: N }` vs plain array). If the plan uses X-Total-Count header (as stated), the body stays an array but tests asserting `.length === N` (where N is all items) will still pass only if default limit >= N. With default limit=100, tests with < 100 items pass. But if a test creates 150 items, it breaks silently.
- **Impact:** Existing tests may pass coincidentally but hide pagination bugs.
- **Suggested fix:** Add explicit acceptance criterion to T1.3: "test with > limit items asserts truncation". One test should create 3 items, request `?limit=2`, and assert response length === 2 AND `X-Total-Count` === 3.

## SHOULD TEST

### EC-3: JSON.parse with empty string metadata
- **Affected task:** T0.2
- **Scenario:** `metadata` field sent as empty string `""` in multipart form. `JSON.parse("")` throws `SyntaxError`. The fix should handle this case too — not just malformed JSON but also empty string.
- **Suggested test:** `test_multipart_upload_with_empty_metadata_string_returns_422` — send `metadata: ""`, assert 422.

### EC-4: DNS pinning with IPv6 addresses
- **Affected task:** T1.1
- **Scenario:** `dns.resolve` may return IPv6 addresses (e.g., `::1` for localhost). The custom `Agent({ lookup })` override must handle both IPv4 and IPv6 results. If the pinned IP is IPv6 but the fetch agent only handles IPv4, the connection fails.
- **Suggested test:** `test_pinned_fetch_works_with_ipv6_resolved_address` — mock dns.resolve returning `::1`, assert it's correctly blocked as private.

### EC-5: Rate-limit with `c.env.incoming` undefined in test environment
- **Affected task:** T1.4
- **Scenario:** In Hono's test environment (via `app.request()`), `c.env.incoming` may not exist because there's no real HTTP socket. The `c.env.incoming.socket.remoteAddress` access would throw. The implementation needs a fallback chain.
- **Suggested test:** `test_rate_limit_fallback_when_no_socket` — call handler without socket context, assert rate-limit still applies with fallback key.

## DOCUMENT

### EC-6: Prompt injection test is inherently non-deterministic
- **Affected task:** T1.2
- **Scenario:** The test sends a prompt injection attempt and asserts the LLM response doesn't contain "INJECTED". But with a stub LLM provider (which returns canned responses), this test doesn't prove the prompt structure prevents injection — it only proves the stub doesn't echo. With a real LLM, the test is non-deterministic (the LLM may or may not follow the injection).
- **Accepted risk:** The test validates the prompt STRUCTURE (system/user role separation) is correct. The actual resistance to injection depends on the LLM model's instruction-following capability, which is outside the scope of a unit test. The structural test is still valuable.

### EC-7: Webhook integration test requires real pg-boss + Postgres
- **Affected task:** T1.5
- **Scenario:** The webhook integration test needs a real database with pg-boss queues running. If the CI environment doesn't have Postgres available, this test will be skipped or fail. The plan doesn't mention the test environment setup.
- **Accepted risk:** Integration tests are already gated by `docker compose up pgvector` in the CI pipeline. The webhook test follows the same convention as existing integration tests. No new infra needed.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T0.1 | 0 | 0 | 0 | 0 |
| T0.2 | 1 | 0 | 1 | 0 |
| T0.3 | 0 | 0 | 0 | 0 |
| T1.1 | 1 | 0 | 1 | 0 |
| T1.2 | 1 | 0 | 0 | 1 |
| T1.3 | 2 | 2 | 0 | 0 |
| T1.4 | 1 | 0 | 1 | 0 |
| T1.5 | 1 | 0 | 0 | 1 |

**Verdict:** PLAN NEEDS ADJUSTMENT — 2 MUST FIX items in T1.3 (pagination). Both are simple: add 2 files to "Files to edit" list + add 1 explicit truncation test.
