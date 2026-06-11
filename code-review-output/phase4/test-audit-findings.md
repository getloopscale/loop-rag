# Phase 4 - Test Audit Report

**Date:** 2026-06-10
**Agent:** test-auditor
**Project:** theo-rag (TypeScript pnpm monorepo)

## Summary

| Metric | Value |
|---|---|
| Total test files audited | 125 |
| Total active tests counted | ~681 |
| Test audit rows registered | 125 |
| Phase 4 findings registered | 8 |
| Files marked inspected (test + source) | 140 |
| Coverage gate (>=60%) | 69.3% PASS |
| it.todo deferred tests | 5 (3 in worker, 2 in webhooks integration) |

## Test Pyramid Assessment

| Layer | File Count | Test Count (approx.) | Assessment |
|---|---|---|---|
| Unit (packages/*/src/**/*.test.ts) | 78 | ~465 | Strong base. Good DI and mocking patterns. |
| Contract (packages/api/tests/contract/) | 12 | ~132 | Solid API contract validation. |
| Integration (packages/*/tests/integration/) | 34 | ~80 | Moderate. Some files very thin (1-2 tests). |
| E2E (packages/*/tests/e2e/) | 0 | 0 | None. Dogfood runner fills this role partially. |
| Dogfood (packages/api/dogfood/) | 1 | 9 | Runner orchestration tests only. |

**Pyramid verdict:** Healthy. Strong unit base (78 files), moderate integration (34 files), zero formal E2E. The dogfood runner substitutes for E2E but tests the runner orchestration, not end-to-end scenarios. The missing E2E layer is acceptable given the contract test coverage and the dogfood scenario system.

## High-Severity Findings (Phase 3 Cross-Reference)

### 1. No test for document_id vs doc_id key mismatch (Phase 3 #62 - HIGH)

- **Code:** `packages/api/src/server/handlers/documents-content.ts:132` sends `{ document_id: id }`
- **Worker:** `packages/api/src/worker.ts:78` expects `job.data.doc_id`
- **Test gap:** `documents-content.contract.test.ts` tests HTTP responses only, never asserts the queue payload key
- **Integration proof:** `worker-pipeline.integration.test.ts` constructs jobs with `{ doc_id: ... }`, confirming the expected key
- **Impact:** PUT /file re-ingest silently fails at the worker level

### 2. No test for unguarded JSON.parse in multipart metadata (Phase 3 #60 - HIGH)

- **Code:** Multipart upload handler parses user-supplied metadata string via JSON.parse
- **Test gap:** `documents-upload.contract.test.ts` has only 3 tests; none send a metadata field
- **Impact:** Malformed JSON metadata crashes the server with an unhandled exception

### 3. No test for SSRF TOCTOU DNS rebinding (Phase 3 #81 - HIGH security)

- **Code:** `assertPublicUrl` validates DNS, but nothing pins the resolved IP for the subsequent fetch
- **Test gap:** `url-safety.test.ts` has 15 tests for IP range validation using DI resolver, but no test for DNS rebinding between validation and fetch
- **Impact:** DNS rebinding allows SSRF bypass in production

## Medium-Severity Findings

### 4. Webhook document.created integration test is empty (0/2 todos)

- **File:** `packages/api/tests/integration/webhooks-document-created.integration.test.ts`
- **Status:** 0 active tests, 2 it.todo placeholders
- **Impact:** No integration validation of the complete webhook delivery flow

### 5. Rate limit X-Forwarded-For spoofing untested (Phase 3 #88)

- **File:** `packages/api/src/server/middleware/rate-limit.test.ts`
- **Status:** Tests counter logic only; no test for key derivation from spoofable header

### 6. webhook-endpoints-store-pg has only 1 test for CC=10-13 store

- **File:** `packages/api/src/server/store/webhook-endpoints-store-pg.test.ts`
- **Status:** 1 test for a store with two complex query methods

## Low-Severity Findings

### 7. 3 it.todo deferred in worker tests (EC-15, F-inf-5, EC-14)

Worker test files document 3 deferred tests with rationale. While transparent, these represent invisible debt.

### 8. No test for unbounded Map growth (Phase 3 #61, #73)

Neither `rate-limit.test.ts` nor `token-bucket.test.ts` tests memory pressure from large key spaces.

## Flakiness Assessment

| Signal | Count | Assessment |
|---|---|---|
| setTimeout in unit tests | 6 occurrences in worker.test.ts | **Acceptable** - all under vi.useFakeTimers() |
| Math.random without seed | 1 occurrence in chunk.test.ts | **Minor risk** - used for name uniqueness, not logic |
| Real network calls in unit tests | 0 | Clean |
| it.skip / describe.skip | 4 occurrences | **Acceptable** - all use it.skipIf(!process.env.OPENAI_API_KEY) with clear condition |
| Commented-out tests | 0 | Clean |

**Overall flakiness:** Low. The codebase consistently uses `vi.useFakeTimers()` for time-dependent tests and `vi.spyOn(Math, 'random')` for randomness. Integration tests requiring external services use conditional skips with `skipIf`, which is the correct pattern.

## Determinism Practices

- **Good:** Token bucket and worker polling tests use `vi.useFakeTimers()` + `vi.advanceTimersByTimeAsync()` for deterministic async control
- **Good:** OpenAI embedder backoff tests mock `Math.random` with `vi.spyOn`
- **Good:** No real network calls in unit tests; DI resolver pattern in url-safety tests
- **Minor concern:** `chunk.test.ts` uses `Math.random().toString(36)` for collection name uniqueness without seeding; collision risk is negligible but breaks strict determinism

## Test Quality Observations

### Strengths

1. **DI-first testing:** Both packages consistently use dependency injection for testability. The worker tests inject fakePool, fakeQueue, stubRepos. url-safety uses DnsResolver DI.
2. **Edge case documentation:** Tests reference plan task IDs (T1.1, T3.2), edge case IDs (EC-1 through EC-15), and finding IDs (F-dom-1, F-inf-2). This traceability is excellent.
3. **Error path coverage:** Worker tests cover abort lifecycle, poll error recovery, status transitions on failure, clearInterval cleanup on all exit paths.
4. **Webhook fan-out resilience:** enqueuer tests verify best-effort delivery continues when individual endpoints fail.
5. **Contract test layer:** The contract/ directory provides a clean API surface validation layer between unit and integration tests.

### Weaknesses

1. **Handler tests missing:** No direct unit tests for handler files (`documents.ts`, `documents-content.ts`, `collections.ts`, `answers.ts`, `retrievals.ts`). These 643+ LOC files with CC=14-17 are tested only through contract tests that exercise HTTP endpoints, not internal logic branches.
2. **Integration test thinness:** Several integration test files have only 1-2 tests (worker-drain, worker-pipeline-abort, answers-pg, retrievals-pg). These are gate-keeping tests, not thorough boundary exercises.
3. **No handler-level mock tests:** The contract tests cannot mock queue/pipeline dependencies, so error paths that require queue availability (503 responses) mask the actual validation logic underneath.

## Conclusion

The test suite is well-structured with strong DI practices and good determinism. The primary gaps are concentrated in the API handler layer where Phase 3's highest-severity findings (document_id/doc_id mismatch, unguarded JSON.parse, SSRF TOCTOU) have zero test coverage. These three gaps should be addressed before the next release.

The Phase 3 code review did not miss any class of error handling across multiple files; the gaps are localized to specific handler interactions with the queue and external fetch subsystems. No loop-back to Phase 3 is warranted.

---
PHASE_4_COMPLETE
