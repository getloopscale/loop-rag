# Code Review Report — @usetheo/rag

**Date:** 2026-06-11
**Target:** `/home/paulo/Projetos/usetheo/theo-data/theo-rag`
**Mode:** full (5 phases)
**Coverage:** 99.7% (374/375 files)
**Components:** 14
**Total findings:** 97 (2 critical, 15 high, 52 medium, 23 low, 5 info)

---

## Executive Summary

TheoRag is a well-architected TypeScript RAG pipeline with strong DIP discipline and clean separation between contract, domain, and infrastructure layers. All 5 design patterns examined (Strategy, Factory, Repository, Builder, Observer) are applied correctly. The codebase passes 678 tests with healthy pyramid balance.

However, the review surfaces **2 critical complexity hotspots**, **3 high-severity bugs** (silent data corruption, input validation gap, SSRF vector), and a **license mismatch** that needs immediate reconciliation. The API handler layer (`packages/api/src/server/handlers/`) concentrates most findings — it is the primary remediation target.

---

## Severity Matrix

| Category | Critical | High | Medium | Low | Total |
|---|---|---|---|---|---|
| complexity | 2 | 8 | 23 | 2 | 35 |
| maturity | — | — | 4 | 10 | 14 |
| completeness | — | 1 | 3 | 3 | 12 |
| test | — | 3 | 3 | 2 | 8 |
| contract | — | 1 | 5 | — | 6 |
| design_pattern | — | — | — | — | 5 |
| error_handling | — | 1 | 2 | 2 | 5 |
| security | — | 1 | 3 | — | 4 |
| performance | — | — | 4 | — | 4 |
| code | — | — | 2 | — | 2 |
| **Total** | **2** | **15** | **52** | **23** | **97** |

---

## Top 10 Findings

### 1. [CRITICAL] UrlSafetyError.constructor — CC=42
- **File:** `packages/api/src/server/lib/url-safety.ts:40`
- **Evidence:** lizard reports cyclomatic complexity 42; a massive switch/case mapping error codes
- **Fix:** Replace switch/case with a lookup table (`Record<string, string>`)

### 2. [CRITICAL] createOpenAILlmProvider — CC=26
- **File:** `packages/core/src/domain/llm-providers/openai-llm-provider.ts:85`
- **Evidence:** Factory function mixing config validation, streaming logic, and error handling in one body
- **Fix:** Extract streaming path and error mapping into separate functions

### 3. [HIGH] Job payload key mismatch — silent data corruption
- **File:** `packages/api/src/server/handlers/documents-content.ts:132`
- **Evidence:** Handler sends `{ document_id: id }` but worker reads `job.data.doc_id`. PUT /file returns 202 but content is never re-processed.
- **Fix:** Align key to `doc_id` in the handler enqueue call

### 4. [HIGH] Unguarded JSON.parse of user metadata
- **File:** `packages/api/src/server/handlers/documents.ts:506`
- **Evidence:** Multipart upload passes raw metadata string to `JSON.parse` without try/catch. Malformed JSON => unhandled 500.
- **Fix:** Wrap in try/catch, return 422 with structured error

### 5. [HIGH] SSRF TOCTOU via DNS rebinding
- **File:** `packages/api/src/server/lib/url-safety.ts:14`
- **Evidence:** `assertPublicUrl` validates resolved IP, but subsequent `fetch` re-resolves DNS. Attacker can rebind between calls.
- **Fix:** Pin resolved IP for the fetch (pass to a custom agent/dispatcher)

### 6. [HIGH] License mismatch — README says MIT, LICENSE is Apache-2.0
- **File:** `README.md:41`
- **Evidence:** README hero + OpenAPI spec say MIT; `LICENSE` file + both `package.json` files say Apache-2.0
- **Fix:** Update README and OpenAPI spec to say Apache-2.0

### 7. [HIGH] No pagination on GET /v1/documents and GET /v1/collections
- **File:** `packages/api/src/server/handlers/documents.ts:1` (list handler)
- **Evidence:** Unbounded SELECT returns all rows; production with thousands of documents will OOM
- **Fix:** Add `?limit=&offset=` query params with default limit 100

### 8. [HIGH] Rate limit key from spoofable X-Forwarded-For
- **File:** `packages/api/src/server/middleware/rate-limit.ts` (implied)
- **Evidence:** Rate limiter derives client identity from X-Forwarded-For header without trusted proxy validation
- **Fix:** Use `c.req.header('cf-connecting-ip')` or validate proxy chain

### 9. [HIGH] Prompt injection risk in /v1/documents/:id/summary
- **File:** `packages/api/src/server/handlers/documents-content.ts` (summary handler)
- **Evidence:** Raw document content concatenated directly into LLM prompt template
- **Fix:** Sanitize or use structured message format with system/user role separation

### 10. [HIGH] Webhook integration test is empty placeholder
- **File:** `packages/api/tests/integration/webhooks-document-created.integration.test.ts`
- **Evidence:** `describe.todo` with 0 active assertions despite R4.1.6 being marked DONE
- **Fix:** Implement the 2 planned test cases

---

## Test Coverage Analysis

| Package | Unit Tests | Integration Tests | E2E | Total |
|---|---|---|---|---|
| packages/core | 332 | ~30 | — | ~362 |
| packages/api | 346 | ~20 | dogfood scenarios | ~366 |
| **Total** | **678** | **~50** | **scenarios** | **~728** |

**Pyramid shape:** Healthy — strong unit base, moderate integration. No formal E2E but dogfood runner partially fills the gap.

**Critical gaps:** 3 high-severity Phase 3 findings have zero test coverage (findings #90, #91, #92).

---

## Design Patterns Assessment

All 5 patterns examined are **applied correctly**:

| Pattern | Verdict | Key Evidence |
|---|---|---|
| Strategy / DIP | applied_correctly | 6 DIP interfaces in PipelineDeps |
| Factory | applied_correctly | createAnswerPipeline with eager validation |
| Repository | applied_correctly | 5 repos with dual in-memory + Postgres impls |
| Builder | applied_correctly | ParamBuilder for SQL parameterization |
| Observer / Pub-Sub | applied_correctly | pg-boss webhook fan-out |

---

## Remediation Plan (Priority Order)

| Priority | Finding | Effort | Impact |
|---|---|---|---|
| P0 | #3 — Fix doc_id key mismatch | 5 min | Fixes silent data corruption |
| P0 | #4 — Guard JSON.parse in multipart | 10 min | Prevents 500 on bad input |
| P0 | #6 — Fix license to Apache-2.0 in README | 5 min | Legal compliance |
| P1 | #5 — Pin DNS resolution for SSRF | 2h | Security (OWASP A10) |
| P1 | #9 — Sanitize LLM prompt input | 1h | Prompt injection mitigation |
| P1 | #7 — Add pagination to list endpoints | 2h | Production stability |
| P2 | #1 — Refactor url-safety switch to lookup | 30 min | Reduces CC from 42 to ~5 |
| P2 | #2 — Extract streaming from LLM provider | 1h | Reduces CC from 26 to ~10 |
| P2 | #8 — Validate proxy chain for rate limiting | 1h | Security hardening |
| P3 | #10 — Implement webhook integration tests | 1h | Test coverage |
| P3 | Complexity hotspots (8 high CC findings) | 4h | Maintainability |
| P4 | Maturity findings (14 items) | 2h | Code quality polish |

**Estimated total remediation:** ~15h for P0-P2, ~7h for P3-P4.

---

## Quality Gates Summary

| Phase | Score | Verdict |
|---|---|---|
| Phase 2 — Completeness | 0.88 | PASS |
| Phase 3 — Code Review | 0.85 | PASS |
| Phase 4 — Test Audit | 0.87 | PASS |

---

## What Was NOT Reviewed

- **Runtime behavior:** No dynamic analysis, load testing, or profiling
- **CI/CD pipelines:** `.github/workflows/` not audited
- **Cloud/deployment config:** No Kubernetes, Terraform, or cloud-specific review
- **Dependency vulnerabilities:** No CVE scan (use `/deps-audit` for that)
- **Performance benchmarks:** No latency or throughput measurement
