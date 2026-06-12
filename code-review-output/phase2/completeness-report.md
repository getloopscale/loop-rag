# Phase 2 -- Completeness Audit Report

**Project:** TheoRag (`@usetheo/rag` + `@usetheo/rag-api`)
**Auditor:** completeness-auditor
**Date:** 2026-06-10
**Files inspected:** 22
**Findings registered:** 12 (1 high, 3 medium, 3 low, 5 info)

---

## Summary

The codebase is substantially complete relative to its documented promises. The 6-stage pipeline (Loader, Chunker, Embedder, Retriever, Reranker, LlmProvider) is fully implemented at the library level. All 28 REST endpoints claimed in documentation exist in the handler code. Auth, rate limiting, webhook delivery, and hybrid retrieval are all implemented and match claims.

Three categories of gap were identified:

1. **License confusion** (high) -- README, CLAUDE.md, OpenAPI spec, and the actual LICENSE file disagree on MIT vs Apache-2.0.
2. **SSE streaming at API level** (medium) -- claimed as shipped in README but only implemented at the lib level; the REST endpoint is sync-only.
3. **Stub tests** (medium/low) -- several `it.todo` and one `describe.todo` test skeleton for webhook integration.

---

## Findings

### HIGH

| # | Title | File | Line |
|---|---|---|---|
| 1 | License mismatch: README says MIT, LICENSE file is Apache-2.0 | README.md | 41 |

**Detail:** README hero section states "MIT licensed" (line 41). The comparison table says "Apache-2.0" (line 210). CLAUDE.md says "MIT". The actual `LICENSE` file contains the full Apache License 2.0 text. Both `package.json` files declare `"license": "Apache-2.0"`. The OpenAPI spec (`app.ts:191`) also says MIT. Three different answers to "what is the license?" exist in the same repository.

### MEDIUM

| # | Title | File | Line |
|---|---|---|---|
| 2 | Streaming SSE claimed in README but not exposed via REST API | answers.ts | 61 |
| 4 | Webhook integration test is describe.todo stub | webhooks-document-created.integration.test.ts | 22 |
| 7 | OpenAPI spec license field says MIT, actual license is Apache-2.0 | app.ts | 191 |

**Finding 2 detail:** README line 49 lists "Streaming SSE" as a shipped feature. README line 143 says POST /v1/answers supports "(sync or SSE stream)". The lib-level `answerStream()` is fully implemented. However, the REST API handler only calls `pipeline.answer()` synchronously. The API ROADMAP.md (line 91) explicitly acknowledges this: "Streaming SSE DEFERRED para R4.1.5.x". The README presents this as available at the API level, which is inaccurate.

**Finding 4 detail:** R4.1.6 Webhooks is marked DONE in ROADMAP.md, but the webhook delivery integration test (`webhooks-document-created.integration.test.ts`) is entirely `describe.todo` with 2 `it.todo` stubs. The contract tests and unit tests for webhook components exist, but the end-to-end integration test (the Goal SMART gate) remains unimplemented.

### LOW

| # | Title | File | Line |
|---|---|---|---|
| 3 | README test count inconsistencies across sections | README.md | 57 |
| 5 | Multiple it.todo test stubs in worker tests | worker-stage-executor.test.ts | 288 |
| 8 | Dogfood scenarios s003/s004 are placeholders | ROADMAP.md | 83 |

### INFO (coverage records)

| # | Title |
|---|---|
| 6 | TODO in token-bucket.ts -- LRU bound (YAGNI-acknowledged) |
| 9 | Reserved tracer slot in createApp (R2.4 Planned) |
| 10 | no_completeness_issues: core pipeline library |
| 11 | no_completeness_issues: auth and rate limiting |
| 12 | no_completeness_issues: REST endpoint coverage |

---

## Stubs and TODO scan

Only 1 TODO found across all `.ts` files:
- `packages/api/src/server/lib/token-bucket.ts:65` -- YAGNI-acknowledged Map size bound

6 `it.todo` / `describe.todo` entries found:
- `packages/api/tests/integration/webhooks-document-created.integration.test.ts:22` -- describe.todo (2 it.todo inside)
- `packages/api/src/worker-stage-executor.test.ts:288` -- EMBEDDINGS_DIM parity guard
- `packages/api/src/worker.test.ts:179` -- deferred worker test
- `packages/api/src/worker.test.ts:566` -- F-inf-5 re-entrancy guard

No `throw new Error('not implemented')` found in production code (only in test type-checking fixture at `packages/core/src/domain/pipeline/types.test.ts:35`).

No empty function bodies found in production code.

---

## Promise vs Implementation Cross-Reference

| README Claim | Status | Evidence |
|---|---|---|
| 6-stage pipeline | Implemented | All 6 DIP interfaces + factories present |
| 4 loaders (PDF, MD, HTML, TXT) | Implemented | loaders/index.ts exports 4 create* factories |
| Hybrid retrieval (vector + keyword + RRF) | Implemented | retrievers/index.ts exports vector, keyword, hybrid |
| Local reranking (cross-encoder) | Implemented | rerankers/ has createLocalReranker |
| Streaming SSE (pipeline.answerStream) | Lib: implemented; API: **missing** | answer-stream.ts present; no SSE endpoint in API |
| Marker-based citations | Implemented | pipeline/_internal/citations.ts |
| 20+ REST endpoints | Implemented (28) | 28 route registrations in handlers/ |
| Multipart upload | Implemented | documents.ts:454 POST /v1/documents multipart |
| Content replacement (PUT raw/url/file) | Implemented | documents.ts:520, :570; documents-content.ts:79 |
| Webhook delivery (HMAC + retry + DLQ) | Implemented | webhook-delivery-worker.ts, webhook-signing.ts |
| Auth + rate limiting | Implemented | auth/middleware.ts + middleware/rate-limit.ts |
| pgvector + Drizzle + HNSW | Implemented | vectorstore/ schema + retrievers/ |
| OpenAPI 3.1 spec | Implemented | app.ts:183 app.doc('/v1/openapi.json', ...) |
| License: Apache-2.0 | **Contradicted by README** | LICENSE file = Apache-2.0; README hero = "MIT" |

---

## Dead Code Assessment

No significant dead code detected. All public exports from `@usetheo/rag` subpath barrels are consumed either by the API package or by tests. The `readinessProbe` slot in `CreateAppOptions` (app.ts:70) is reserved but typed as `() => boolean` and currently unused -- this is a documented forward-looking DI slot, not dead code.

---

## Planned Features (not yet implemented, correctly documented as Planned)

- R2.3 Evaluation harness (recall@k, MRR) -- Planned
- R2.4 Observability (OpenTelemetry) -- Planned
- R3.1 Anthropic provider -- Planned (YAGNI-deferred)
- R4.2 SDK TypeScript -- Planned
- R4.3 SDK Python -- Planned
- R4.4 Dashboard -- Decision pending

All of these are correctly marked as "Planned" in both README and CLAUDE.md roadmap tables.
