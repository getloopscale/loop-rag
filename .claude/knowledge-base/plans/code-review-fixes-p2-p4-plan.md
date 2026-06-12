# Plan: Code Review Fixes P2-P4 — Complexity, Maturity, DRY

> **Version 1.1** — Resolve the remaining medium/low findings from the FAANG code review: complexity hotspots (CC reduction), maturity patterns (naming, duplication), DRY violations, plus 5 delta findings from re-scan (2026-06-11): Zod validation bypass, webhook delivery edge cases, read-modify-write race, rate-limiter unbounded Map. Follows code-review-fixes-p0-p1 plan.

## Goal

> "Reduce cyclomatic complexity of the 2 critical hotspots below CC=15 and resolve 80 medium/low findings so that `pnpm test` passes green AND lizard reports zero functions with CC>20, measured by `lizard packages/ -C 20 -w` returning exit code 0."

## Context

After P0-P1 fixes land, 80 findings remain: 35 complexity (2 critical CC hotspots, 8 high CC, 23 medium CC), 14 maturity (naming, DRY), and 31 others (patterns applied_correctly — no action; test pyramid notes — addressed in P0-P1). This plan focuses on the actionable subset: CC reduction + DRY extraction + naming fixes.

Depends on: `code-review-fixes-p0-p1-plan.md` merged first.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/server/lib/url-safety.ts` | 140 | `5d4ae71` (2026-06-06) | SSRF protection | CC=42 in constructor — refactor to lookup table |
| `packages/core/src/domain/llm-providers/openai-llm-provider.ts` | 208 | `4a5cf10` (2026-06-10) | OpenAI LLM provider factory | CC=26 — extract streaming + error paths |
| `packages/api/src/server/store/documents-store.ts` | 183 | `c7e5279` (2026-06-06) | In-memory + PG document store | CC=22 in createInMemoryDocumentsRepository |
| `packages/api/src/server/handlers/documents.ts` | 642 | `16419ac` (2026-06-10) | Document CRUD handlers | God file — 6 functions CC>=14 |
| `packages/api/src/server/handlers/retrievals.ts` | 228 | `1324fe7` (2026-06-07) | Retrieval handler | CC=17 |
| `packages/api/src/server/handlers/answers.ts` | 142 | `1324fe7` (2026-06-07) | Answer handler | CC=16 |
| `packages/api/src/server/handlers/documents-content.ts` | 140 | `4abb1e8` (2026-06-10) | Content handlers | CC=17 |
| `packages/api/src/worker.ts` | 529 | `3aee6c6` (2026-06-07) | Async job processor | CC=17 |
| `packages/api/src/worker-stage-executor.ts` | 218 | `5c36323` (2026-06-07) | Stage executor | Magic literal 1536 |
| `packages/api/src/server/app.ts` | 294 | `4abb1e8` (2026-06-10) | Hono app factory | CC=16 |
| `packages/core/src/domain/embedders/openai-embedder.ts` | 253 | `4a5cf10` (2026-06-10) | OpenAI embedder | CC=19 |
| `packages/api/src/server/handlers/_internal/helpers.ts` | 21 | `4c053ca` (2026-06-11) | Shared handler helpers | readJsonBody casts to T without Zod |
| `packages/api/src/server/handlers/collections.ts` | 127 | `21ea87a` (2026-06-09) | Collection CRUD | POST accepts arbitrary body |
| `packages/api/src/server/_internal/webhook-enqueuer.ts` | 77 | `93ff035` (2026-06-09) | Webhook fan-out | Enqueues with empty delivery_id on failure |
| `packages/api/src/server/_internal/webhook-delivery-worker.ts` | 160 | `93ff035` (2026-06-09) | Webhook delivery | NonRetriableDeliveryError not handled |
| `packages/api/src/server/middleware/rate-limit.ts` | 98 | `7de9b11` (2026-06-11) | Per-key rate limiter | Map grows unbounded |

### Domain glossary

- **CC** — Cyclomatic Complexity; measured by lizard; target CC<=15 per function
- **God file** — Source file >500 LoC with multiple responsibilities (SRP violation)
- **Magic literal** — Hard-coded numeric constant (e.g., `1536`) without named constant

### Architecture boundaries affected

- Complexity refactors are internal to each module — no boundary changes
- DRY extractions create shared helpers within the same package

## Prior Art & Related Work

- **lizard** — Open-source cyclomatic complexity analyzer; baseline scan in `code-review-output/phase3/complexity-findings.md`
- **ESLint max-lines-per-function** — Can enforce function length limits

## Objective

- [ ] url-safety.ts CC reduced from 42 to <10 (lookup table)
- [ ] openai-llm-provider.ts CC reduced from 26 to <15 (extract streaming)
- [ ] documents.ts split into <500 LoC files or functions refactored to CC<15
- [ ] Magic literal 1536 extracted to named constant
- [ ] DRY: readJsonBody + notFound helpers extracted to shared module
- [ ] 4 maturity findings resolved (naming, verbose booleans)
- [ ] Zod validation added to 3 unvalidated handler boundaries
- [ ] Webhook delivery_id guard + NonRetriableDeliveryError handling
- [ ] PUT /raw wrapped in transaction (FOR UPDATE)
- [ ] Rate-limiter Map bounded with LRU eviction

## ADRs

### D1 — Refactor CC hotspots by extraction, not rewrite

**Decision:** Extract complex branches into named functions. Do not rewrite the logic.

**Rationale:** Per KISS — extraction reduces CC without changing behavior. A rewrite risks regressions.

**Alternatives considered:**
- Full rewrite of url-safety.ts: unnecessary risk for a working module with 15 passing tests. Rejected.

### D2 — Shared handler helpers in _internal/ module

**Decision:** Extract `readJsonBody`, `notFound`, and `parsePagination` into `packages/api/src/server/handlers/_internal/helpers.ts`.

**Rationale:** DRY — these 3 functions are duplicated across 3+ handler files (findings #78, #79). Extract per Rule of 3.

**Alternatives considered:**
- Leave duplicated: violates DRY (global CLAUDE.md Section 12). Rejected.

### D3 — Named constants for embedding dimensions

**Decision:** Extract `1536` to `DEFAULT_EMBEDDING_DIM` in a shared constants module.

**Rationale:** Magic literal appears in 3 production files (finding #80). Named constant makes the intent clear.

**Alternatives considered:**
- Environment variable: overkill for a compile-time constant. Rejected per KISS.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Extraction refactors may break callers if signatures change | Medium | Pure extraction — same input/output, just moved. All tests must pass. | Implementor |
| documents.ts is 642 LoC — large diff surface | Medium | Work in small atomic commits per function extracted | Implementor |
| CC measurement depends on lizard availability | Low | lizard is pip-installable; fallback to manual count | Implementor |

## Unresolved Questions

- Q1 — Should documents.ts be split into multiple handler files (e.g., documents-crud.ts, documents-upload.ts, documents-list.ts) or just have functions extracted? Recommendation: extract functions first, split file if still >500 LoC after extraction.

## Dependency Graph

```
Phase 0 (CC critical hotspots) — can parallelize T0.1 and T0.2
    |
    v
Phase 1 (CC high hotspots + DRY + maturity)
    |
    v
Phase 2 (Integration Validation)
```

---

## Phase 0: Critical CC Hotspots (2 tasks)

**Objective:** Reduce the 2 critical CC functions below 15.

### T0.1 — Refactor url-safety.ts: switch/case to lookup table (CC 42 -> ~5)

#### Objective
Replace the massive switch/case in UrlSafetyError constructor with a Record lookup.

#### Why this step

**Action:** Create `const ERROR_MESSAGES: Record<string, string> = { ... }` and replace the switch with `this.message = ERROR_MESSAGES[code] ?? 'Unknown error'`.

**Reasoning:** CC=42 is the highest in the codebase. A lookup table is O(1) and CC=1. Finding #13 (critical).

#### Files to edit
```
packages/api/src/server/lib/url-safety.ts — replace switch with lookup
```

#### Tasks
1. RED: Existing 15 tests serve as regression suite
2. GREEN: Replace switch with Record lookup
3. VERIFY: `pnpm test` + `lizard packages/api/src/server/lib/url-safety.ts -C 15`

#### TDD
```
RED:     Existing 15 tests (all must still pass)
GREEN:   Replace switch with lookup table
REFACTOR: Remove dead switch/case code
VERIFY:  pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] No function in url-safety.ts has CC > 10
- [ ] All 15 existing tests pass
- [ ] LoC reduced (switch removal)

#### DoD
- [ ] Commit on `develop`

### T0.2 — Refactor openai-llm-provider.ts: extract streaming (CC 26 -> ~12)

#### Objective
Extract streaming logic and error mapping from the factory function.

#### Why this step

**Action:** Extract `handleStreamingResponse()` and `mapOpenAIError()` as separate functions.

**Reasoning:** CC=26 from mixing config, streaming, and error handling in one body. Extraction per SRP. Finding #14 (critical).

#### Files to edit
```
packages/core/src/domain/llm-providers/openai-llm-provider.ts — extract 2 functions
```

#### Tasks
1. RED: Existing tests serve as regression
2. GREEN: Extract `handleStreamingResponse` + `mapOpenAIError`
3. VERIFY: `pnpm test`

#### TDD
```
RED:     Existing LLM provider tests
GREEN:   Extract functions
VERIFY:  pnpm --filter @usetheo/rag test
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] No function in file has CC > 15
- [ ] All existing tests pass
- [ ] File stays under 250 LoC

#### DoD
- [ ] Commit on `develop`

---

## Phase 1: High CC + DRY + Maturity (4 tasks)

**Objective:** Address remaining high-CC functions, DRY violations, and maturity patterns.

### T1.1 — Extract shared handler helpers (DRY)

#### Objective
Create `_internal/helpers.ts` with `readJsonBody`, `notFound`, `parsePagination`.

#### Files to edit
```
packages/api/src/server/handlers/_internal/helpers.ts (NEW)
packages/api/src/server/handlers/documents.ts — import from helpers
packages/api/src/server/handlers/collections.ts — import from helpers
packages/api/src/server/handlers/retrievals.ts — import from helpers
```

#### Tasks
1. Create helpers.ts with the 3 extracted functions
2. Replace inline duplicates in 3 handler files with imports
3. VERIFY: `pnpm test`

#### TDD
```
RED:     Existing handler tests serve as regression
GREEN:   Extract + import
VERIFY:  pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Zero duplicate `readJsonBody` / `notFound` functions across handlers
- [ ] All existing tests pass

#### DoD
- [ ] Commit on `develop`

### T1.2 — Extract DEFAULT_EMBEDDING_DIM constant

#### Objective
Replace magic literal `1536` with named constant.

#### Files to edit
```
packages/core/src/contract/_shared/constants.ts (NEW or existing) — export DEFAULT_EMBEDDING_DIM = 1536
packages/api/src/worker-stage-executor.ts — import constant
packages/core/src/domain/embedders/openai-embedder.ts — import constant
packages/core/src/infrastructure/db/schema.ts — import constant (if applicable)
```

#### Tasks
1. Create or extend constants module
2. Replace 3 occurrences of `1536` with `DEFAULT_EMBEDDING_DIM`
3. VERIFY: `pnpm test && pnpm typecheck`

#### TDD
```
RED:     Existing tests (regression)
GREEN:   Rename constant
VERIFY:  pnpm test
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] `grep -rn "1536" packages/` returns 0 hits in production code (test fixtures OK)
- [ ] Named constant exported from contract

#### DoD
- [ ] Commit on `develop`

### T1.3 — Reduce CC in high-complexity handlers

#### Objective
Extract branches from the 8 HIGH CC functions (CC 16-22) to bring each below CC=15.

#### Files to edit
```
packages/api/src/server/handlers/documents.ts — extract validation + response helpers
packages/api/src/server/handlers/retrievals.ts — extract query builder
packages/api/src/server/handlers/answers.ts — extract prompt assembly
packages/api/src/server/handlers/documents-content.ts — extract summary pipeline
packages/api/src/server/app.ts — extract route registration
packages/api/src/worker.ts — extract stage dispatch
packages/api/src/server/store/documents-store.ts — extract filter builder
packages/core/src/domain/embedders/openai-embedder.ts — extract retry logic
```

#### Tasks
1. For each function with CC>15: identify the extractable branch
2. Extract to named function in same file or _internal/
3. VERIFY after each extraction: `pnpm test`

#### TDD
```
RED:     Existing tests (regression for each file)
GREEN:   Extract branches
VERIFY:  pnpm test after EACH extraction (not batch)
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] lizard reports zero functions with CC > 15 in affected files
- [ ] All existing tests pass
- [ ] No file exceeds 500 LoC

#### DoD
- [ ] Commit on `develop`
- [ ] CHANGELOG updated

### T1.4 — Add Zod validation at 3 unvalidated handler boundaries (delta #145/#156/#157)

#### Objective
Add Zod schema validation to PATCH /documents, POST /collections, and the readJsonBody helper.

#### Why this step

**Action:** Add Zod `.parse()` at the handler boundary for: (1) `readJsonBody` in `_internal/helpers.ts:20` which casts empty object to T without validation, (2) PATCH /documents/:id in `documents.ts:386` which accepts arbitrary fields, (3) POST /collections in `collections.ts:85` which accepts arbitrary body.

**Reasoning:** Per error handling rules (global CLAUDE.md §8): validate at boundaries, fail-fast. These 3 handler boundaries pass unvalidated JSON to repositories. Re-scan findings #145, #156, #157 (MEDIUM). The webhooks handler already does this correctly with Zod — apply the same pattern.

#### Evidence
- `handlers/_internal/helpers.ts:20`: `readJsonBody` casts `{}` to `T` without parsing
- `handlers/documents.ts:386`: PATCH handler passes body without Zod
- `handlers/collections.ts:85`: POST handler passes body without Zod

#### Files to edit
```
packages/api/src/server/handlers/_internal/helpers.ts — add Zod schema param to readJsonBody
packages/api/src/server/handlers/documents.ts — wire Zod for PATCH
packages/api/src/server/handlers/collections.ts — wire Zod for POST
packages/api/tests/contract/documents.contract.test.ts — add unknown-fields test
packages/api/tests/contract/collections.contract.test.ts — add invalid-body test
```

#### Tasks
1. RED: Write tests: PATCH /documents with unknown fields returns 422, POST /collections with invalid types returns 422
2. GREEN: Add Zod `.parse()` or `.safeParse()` at each boundary, return 422 on failure
3. VERIFY: `pnpm test`

#### TDD
```
RED:     test_patch_document_rejects_unknown_fields
RED:     test_post_collection_rejects_invalid_types
GREEN:   Wire Zod validation at each boundary
VERIFY:  pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] PATCH /documents/:id validates body against Zod schema
- [ ] POST /collections validates body against Zod schema
- [ ] readJsonBody accepts a Zod schema param for validation
- [ ] Unknown fields rejected with 422
- [ ] All existing tests pass

#### DoD
- [ ] Commit on `develop`
- [ ] CHANGELOG updated

### T1.5 — Fix webhook delivery_id on recordDelivery failure (delta #180/#194)

#### Objective
Fix two webhook delivery issues: empty delivery_id when recordDelivery fails, and NonRetriableDeliveryError not stopping pg-boss retries.

#### Why this step

**Action:** (1) In `webhook-enqueuer.ts:67`, do not enqueue the job if `recordDelivery` fails — surface the error instead of sending a job with empty delivery_id. (2) In `webhook-delivery-worker.ts:62`, catch `NonRetriableDeliveryError` and call pg-boss `complete()` instead of letting it retry.

**Reasoning:** Re-scan findings #180 and #194 (MEDIUM). A delivery job with empty delivery_id corrupts the audit trail. pg-boss retries 4xx failures 5 times because it doesn't know `NonRetriableDeliveryError` means "stop".

#### Evidence
- `webhook-enqueuer.ts:67`: enqueues job with empty delivery_id on recordDelivery failure
- `webhook-delivery-worker.ts:62`: NonRetriableDeliveryError not handled distinctly from other errors

#### Files to edit
```
packages/api/src/server/_internal/webhook-enqueuer.ts — fail early if recordDelivery fails
packages/api/src/server/_internal/webhook-delivery-worker.ts — handle NonRetriableDeliveryError
packages/api/tests/contract/webhooks.contract.test.ts — add regression tests
```

#### Tasks
1. RED: Write test: delivery_id is never empty in enqueued job; NonRetriableDeliveryError marks job complete (not retry)
2. GREEN: Fix enqueue guard + error handling
3. VERIFY: `pnpm test`

#### TDD
```
RED:     test_enqueue_fails_when_recordDelivery_fails
RED:     test_non_retriable_error_completes_job
GREEN:   Fix enqueuer + delivery worker
VERIFY:  pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Jobs never enqueued with empty delivery_id
- [ ] NonRetriableDeliveryError causes job completion, not retry
- [ ] All existing webhook tests pass

#### DoD
- [ ] Commit on `develop`
- [ ] CHANGELOG updated

### T1.6 — Fix PUT /documents/:id/raw read-modify-write race (delta #191)

#### Objective
Wrap the read-modify-write in PUT /documents/:id/raw in a database transaction.

#### Why this step

**Action:** In `documents.ts:562`, wrap the `getDocument()` → `updateDocument()` sequence in a Postgres transaction with SELECT ... FOR UPDATE to prevent concurrent PUT requests from overwriting each other.

**Reasoning:** Re-scan finding #191 (MEDIUM, concurrency). Two concurrent PUT /raw requests can read the same document, both modify it, and the second write silently overwrites the first. The fix is a database-level lock via `FOR UPDATE`.

#### Evidence
- `documents.ts:562`: reads document, then writes update — no transaction boundary

#### Files to edit
```
packages/api/src/server/handlers/documents.ts — wrap in transaction
packages/api/src/server/store/documents-store.ts — add transactional update method if needed
```

#### Tasks
1. RED: Write integration test with concurrent PUT /raw requests asserting no lost update
2. GREEN: Wrap in transaction with FOR UPDATE
3. VERIFY: `pnpm test`

#### TDD
```
RED:     test_concurrent_put_raw_no_lost_update
GREEN:   Transaction + FOR UPDATE
VERIFY:  pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

```
test_concurrent_put_raw_no_lost_update — two parallel PUT /raw on same doc
  via Promise.all; assert both writes are reflected or one gets 409
```

#### Acceptance Criteria
- [ ] PUT /raw uses transaction with FOR UPDATE
- [ ] Concurrent PUT test passes
- [ ] All existing tests pass

#### DoD
- [ ] Commit on `develop`

### T1.7 — Add LRU eviction to rate-limiter Map (delta #210)

#### Objective
Prevent unbounded memory growth in the rate-limiter's sliding window Map.

#### Why this step

**Action:** Add a max-size cap to the `Map` in `rate-limit.ts:22`. When the Map exceeds the cap, evict the oldest entries (LRU-style).

**Reasoning:** Re-scan finding #210 (MEDIUM, performance). Under unique-key traffic (each request with a unique IP/API key), the Map grows without bound. An attacker can exhaust server memory by sending requests with spoofed keys. The TODO(EC-LRU) at `token-bucket.ts:65` acknowledges this but no fix exists.

#### Evidence
- `rate-limit.ts:22`: `Map<string, SlidingWindow>` with no eviction
- `token-bucket.ts:65`: `TODO(EC-LRU)` documents the known gap

#### Files to edit
```
packages/api/src/server/middleware/rate-limit.ts — add LRU eviction
packages/api/src/server/middleware/rate-limit.test.ts (NEW) — test eviction
```

#### Tasks
1. RED: Write test: after MAX_BUCKETS unique keys, oldest entries are evicted
2. GREEN: Add Map size check + eviction on `set()`
3. VERIFY: `pnpm test`

#### TDD
```
RED:     test_rate_limiter_evicts_oldest_when_max_reached
GREEN:   Add eviction logic
VERIFY:  pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Map size never exceeds MAX_BUCKETS (configurable, default 10000)
- [ ] Eviction test passes
- [ ] Rate limiting still works for active keys

#### DoD
- [ ] Commit on `develop`
- [ ] CHANGELOG updated

### T1.8 — Maturity fixes (naming, verbose booleans, WHAT-comments)

#### Objective
Address the 14 maturity findings: improve variable names, remove WHAT-comments, fix verbose boolean returns.

#### Files to edit
```
Various files per maturity-findings.md (10 low + 4 medium findings)
```

#### Tasks
1. Rename vague variables (data -> documentData, result -> queryResult, etc.)
2. Replace verbose boolean returns with direct returns
3. Convert WHAT-comments to WHY-comments or remove
4. VERIFY: `pnpm test && pnpm typecheck`

#### TDD
```
RED:     Existing tests (regression)
GREEN:   Rename + cleanup
VERIFY:  pnpm test
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Zero vague variable names in handler layer
- [ ] Zero verbose boolean returns
- [ ] WHAT-comments converted or removed

#### DoD
- [ ] Commit on `develop`

---

## Phase 2: Integration Validation (MANDATORY)

### T2.1 — Full validation chain

#### Tasks
1. `pnpm typecheck` — zero errors
2. `pnpm lint` — zero warnings
3. `pnpm test` — all tests pass
4. `lizard packages/ -C 20 -w` — zero functions above CC=20

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] All commands exit 0
- [ ] Zero regressions

#### DoD
- [ ] CHANGELOG updated

---

## Coverage Matrix

| # | Finding Category | Count | Task(s) | Resolution |
|---|---|---|---|---|
| 1 | CC critical (CC>=26) | 2 | T0.1, T0.2 | Lookup table + extract streaming |
| 2 | CC high (CC 16-22) | 8 | T1.3 | Extract branches per function |
| 3 | CC medium (CC 10-15) | 23 | T1.3 (partial) | Extract where CC>15; CC 10-15 accepted |
| 4 | DRY: readJsonBody + notFound duplication | 3 | T1.1 | Shared helpers module |
| 5 | DRY: magic literal 1536 | 1 | T1.2 | Named constant |
| 6 | Maturity: naming + comments + booleans | 14 | T1.4 | Rename + cleanup |
| 7 | Design patterns (applied_correctly) | 5 | — | No action needed (positive findings) |
| 8 | CC medium accepted (CC 10-15) | 23 | — | Accepted as-is per KISS |
| 9 | Re-scan #145/#156/#157: Zod validation bypass | 3 | T1.4 | Zod at handler boundaries |
| 10 | Re-scan #180/#194: Webhook delivery edge cases | 2 | T1.5 | Fix delivery_id + NonRetriableError |
| 11 | Re-scan #191: PUT /raw read-modify-write race | 1 | T1.6 | Transaction + FOR UPDATE |
| 12 | Re-scan #210: Rate-limiter unbounded Map | 1 | T1.7 | LRU eviction |

**Coverage: 12/12 categories covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm test` green
- [ ] Zero type errors — `pnpm typecheck`
- [ ] Zero functions with CC > 20 — `lizard packages/ -C 20 -w`
- [ ] File-size budget: no file > 500 LoC
- [ ] CHANGELOG.md updated under `[Unreleased]`

## Failure scenarios

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| Postgres (T1.6 FOR UPDATE) | Transaction deadlock | Two concurrent transactions on same row | One succeeds, other gets 409 or retries |
| pg-boss (T1.5 delivery) | recordDelivery DB failure | Mock store to throw | Job NOT enqueued; error surfaced to caller |

## Final Phase: Integration Validation (MANDATORY)

### Execution

```bash
cd /home/paulo/Projetos/usetheo/theo-data/theo-rag
pnpm typecheck
pnpm lint
pnpm test
pnpm test:integration
```

### Acceptance Criteria

- [ ] All test suites green
- [ ] Zero type errors
- [ ] CC hotspots reduced per targets
