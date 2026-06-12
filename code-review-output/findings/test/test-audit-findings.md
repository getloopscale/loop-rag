# Test Audit Summary -- Phase 4

**Project:** LoopScaleRag (packages/core + packages/api)
**Date:** 2026-06-11
**Agent:** test-auditor
**Test files audited:** 107
**Total test cases:** ~681 (claimed) / ~680 counted

---

## 1. Test Pyramid Assessment

| Layer | File Count | Test Count (approx) | Verdict |
|-------|-----------|---------------------|---------|
| Unit / Contract (core src + api src) | ~62 | ~420 | Healthy base |
| Integration (core tests/integration + api tests/integration) | ~36 | ~220 | Moderate, appropriate |
| E2E / Dogfood (api/dogfood) | 1 runner + scenarios | 9 | Thin but present |

**Verdict: HEALTHY PYRAMID.** The project follows a textbook test pyramid. Unit tests
dominate, integration tests exercise real Postgres boundaries, and E2E scenarios exist
via the dogfood runner. Mock usage is appropriate -- DIP interfaces are injected, not
globals patched.

---

## 2. High-Severity Findings

### F-207: No test for assertPublicUrlPinned / fetchWithPinnedDns (SSRF TOCTOU)

- **Phase 3 cross-ref:** Finding #134 (HIGH - SSRF TOCTOU)
- **Location:** `packages/api/src/server/lib/url-safety.test.ts`
- **Gap:** The TOCTOU fix (`assertPublicUrlPinned` + `fetchWithPinnedDns`) was implemented
  in `url-safety.ts:157-220` but has ZERO test coverage. Only the original `assertPublicUrl`
  is tested (15 tests). The pinned variant returns a `PinnedUrl` with a `pinnedIp` field
  that the fetch function uses to bypass DNS re-resolution, but no test verifies:
  - That `pinnedIp` is populated from the resolved IP
  - That `fetchWithPinnedDns` substitutes the hostname with the pinned IP
  - That the Host header is preserved for TLS SNI
- **Remediation:** Add tests for `assertPublicUrlPinned` (same battery as `assertPublicUrl`
  plus pinned IP verification) and `fetchWithPinnedDns` (hostname substitution, Host header
  preservation, IP literal passthrough).

---

## 3. Medium-Severity Findings

### F-208: No test for PATCH /documents with unknown fields (Zod bypass)
- **Phase 3 cross-ref:** Finding #156
- **Gap:** PATCH handlers accept arbitrary fields without Zod validation. No test sends
  unknown keys to verify rejection.
- **Remediation:** Add contract test sending `{ metadata: {...}, unknown_field: "x" }` to
  PATCH endpoints, expecting 422.

### F-209: No test for empty delivery_id on recordDelivery failure
- **Phase 3 cross-ref:** Finding #180
- **Gap:** Webhook enqueuer best-effort test covers fan-out continuation but not the
  delivery_id value reaching queue.send when recordDelivery fails.
- **Remediation:** Add assertion on `queue.send` call args when `recordDelivery` rejects.

### F-210: No test for rate limiter Map unbounded growth
- **Phase 3 cross-ref:** Finding #173
- **Gap:** Neither token-bucket.test.ts nor rate-limit.test.ts test memory behavior.
- **Remediation:** Add test creating N unique keys and verifying Map size or eviction.

### F-211: No concurrent-PUT test for documents (read-modify-write race)
- **Phase 3 cross-ref:** Finding #191
- **Gap:** collections-pg has a concurrent-PATCH serialization test, but documents-pg
  has no equivalent for PUT /documents/:id/raw.
- **Remediation:** Add concurrent PUT test analogous to collections concurrent PATCH.

### F-212: 3 it.todo tests deferred indefinitely
- **Files:** `packages/api/src/worker.test.ts:179,566`, `packages/api/src/worker-stage-executor.test.ts:288`
- **Gap:** EC-15 parsing retry, F-inf-5 re-entrancy guard, and embeddings dim parity guard.
  Documented but deferred without a timeline.

---

## 4. Low-Severity Findings

### F-213: Math.random jitter in executeWithBackoff without seed
- Retry tests could be flaky from non-deterministic jitter. Low risk since assertions
  are on count not timing.

### F-214: No test for POST /collections body type validation
- Phase 3 finding #157. No test sends invalid field types to verify Zod enforcement.

### F-215: No test for prompt injection in summary endpoint
- Phase 3 finding #192. Hard to test deterministically but a basic adversarial input
  test would provide a regression baseline.

### F-216: webhook-endpoints-store-pg.test.ts has only 1 test
- The Postgres store implementation has 1 test vs 14 for the in-memory equivalent.

---

## 5. Quality Observations

### Strengths
- **Consistent AAA format** across all test files
- **Descriptive test names** that describe behavior (e.g., "aborts when initial doc status
  is deleting", "rejects IPv4-mapped IPv6 wrapping loopback")
- **Tests are independent** -- no shared mutable state, `beforeEach` creates fresh instances
- **vi.useFakeTimers** used correctly for time-dependent tests (worker poll lifecycle)
- **DIP-based mocking** -- injectable interfaces (DnsResolver, WebhookSender, Clock) instead
  of module patching
- **Edge case coverage** in security-critical areas: IPv4-mapped IPv6, CGN range, EC-3/EC-7
  abort lifecycle
- **Conditional skip** for external-API-dependent tests (`it.skipIf(!process.env.OPENAI_API_KEY)`)
  rather than unconditional skip

### Concerns
- **3 it.todo tests** represent documented but permanently deferred coverage
- **Integration tests conditionally skipped** when `LOOPKNOWLEDGE_PG_URI` is absent -- standard
  practice but means CI without Postgres has reduced coverage
- **54 uses of Date.now/new Date** in test files, but all are in integration tests where
  real timestamps are expected (not a flakiness concern)
- **realClock.now() test** in webhook-sender.test.ts uses Date.now() for bounds checking --
  technically non-deterministic but the window is wide enough to be stable

---

## 6. Flakiness Assessment

| Signal | Count | Risk |
|--------|-------|------|
| vi.useFakeTimers (controlled) | 18 uses | LOW -- properly controlled |
| it.skipIf (env-conditional) | 4 tests | LOW -- expected for external APIs |
| describe.skip (env-conditional) | 1 file | LOW -- expected for Postgres |
| Math.random without seed | 1 test file | LOW -- assertions on count not timing |
| Real network calls | 0 in unit tests | NONE |

**Overall flakiness risk: LOW.** The project demonstrates strong test determinism discipline.

---

## 7. Phase 3 Cross-Reference Matrix

| Phase 3 Finding | Severity | Test Coverage? | Gap? |
|-----------------|----------|---------------|------|
| #134 SSRF TOCTOU (DNS pinning) | HIGH | assertPublicUrl tested; pinned variant NOT tested | YES -- HIGH |
| #156 PATCH arbitrary fields | MEDIUM | PATCH happy path tested; no invalid-field test | YES -- MEDIUM |
| #157 POST collections body validation | MEDIUM | POST tested; no invalid-type test | YES -- LOW |
| #158 Cancel-active-job duplication | MEDIUM | Cancel flow well tested at contract + integration | NO |
| #173 Rate limiter Map growth | MEDIUM | Rate limit behavior tested; memory growth not | YES -- MEDIUM |
| #174 DELETE silent catch | LOW | DELETE tested; error swallowing not tested | Marginal |
| #180 Empty delivery_id on failure | MEDIUM | Fan-out tested; delivery_id on failure not | YES -- MEDIUM |
| #182 Bare catch blocks | LOW | Covered indirectly by error path tests | Marginal |
| #191 PUT read-modify-write race | MEDIUM | No concurrent PUT test | YES -- MEDIUM |
| #192 Prompt injection in summary | MEDIUM | Summary endpoint 404/503 tested; no adversarial input | YES -- LOW |
| #194 NonRetriableDeliveryError | MEDIUM | Error paths tested but pg-boss recognition not | Marginal |
| #197 Empty collection in webhook payload | LOW | Webhook payload tested; collection field not checked | Marginal |

---

## 8. Recommendation

The test suite is mature and well-structured. The highest-priority gap is the complete
absence of tests for the DNS pinning functions (`assertPublicUrlPinned` and
`fetchWithPinnedDns`), which represent the fix for the most serious security finding.
Adding tests for these two functions should be the first action item.
