---
slug: r4-api-error-handling
created_at: 2026-06-21
goal: Add a global app.onError that maps unhandled Postgres error classes to correct HTTP statuses (23505→409, 23503→422, 40001/40P01→503) as a safety net, without breaking per-handler recoveries.
---

# Plan: Global app.onError for Postgres error classes (`r4-api-error-handling`)

> **Version 1.0** — Adds a Hono `app.onError` SAFETY NET in `createApp` that maps UNHANDLED Postgres error classes to correct HTTP statuses (23505 unique_violation → 409, 23503 foreign_key_violation → 422, 40001 serialization_failure / 40P01 deadlock_detected → 503 + Retry-After), built from a new generic `pgErrorCode` extractor (reusing the existing `unwrapPgError` cause-walk) + a pure `mapPgError` function. It is a COMPLEMENT, never a replacement: the documents.ts per-handler catches (23505→200 idempotent recovery, 23503 collection-FK→404) keep their early returns and never reach onError. Grounded in `knowledge-base/discoveries/blueprints/r4-api-error-handling-blueprint.md` (SHIPPABLE_WITH_CAVEATS) — ADRs D1 (complement safety net, reuse cause-walk), D2 (static 4-code map, unknown→500). Zero new dependencies (`app.onError` is Hono-native; Unbreakable Rule 9).

## Goal

> Enable the API to return correct HTTP statuses for unhandled Postgres errors (23505→409, 23503→422, 40001/40P01→503), so that DB faults surface as honest 4xx/5xx instead of generic 500, measured by `error-handling.integration.test.ts` returning 409/422/503 for each unhandled PG code AND the existing documents 23505→200 / 23503→404 recovery tests staying green.

## Context

`packages/api/ROADMAP.md` lists `r4-api-error-handling` PENDENTE (Rule-of-3 reached). A 2026-06-21 discovery established: `app.ts` has no `app.onError`, so unhandled PG errors bubble as generic 500; `pg-errors.ts` already walks the cause-chain (`unwrapPgError`, `MAX_CAUSE_CHAIN_DEPTH=10`) and exposes constraint-specific `isUniqueViolation`/`isForeignKeyViolation` but no generic code extractor; `documents.ts createOrReturnCached` catches 23505→200 + 23503→404 with early returns that MUST be preserved (a naive global 23505→409 would corrupt the idempotent recovery). r2r's global FastAPI exception handler (`references/r2r/py/core/main/app.py:67-75`) is the precedent. Transactions that can raise 40001/40P01 already exist (`documents-store-pg.ts` FOR UPDATE, `webhook-reconciler` FOR UPDATE SKIP LOCKED, `collections-store-pg.ts`).

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/server/persistence/pg-errors.ts` | 92 | `6bde6c4` (2026-06-19) | PG error cause-walk + constraint-specific `isUniqueViolation`/`isForeignKeyViolation` | Keep `unwrapPgError` behavior + `MAX_CAUSE_CHAIN_DEPTH=10` + both existing exported helpers (callers in documents.ts) |
| `packages/api/src/server/persistence/pg-error-http.ts` (NEW) | 0 | — | (NEW) pure `mapPgError(err) → {status,body,headers?} \| null` | — |
| `packages/api/src/server/persistence/pg-error-http.test.ts` (NEW) | 0 | — | (NEW) unit tests for the map | — |
| `packages/api/src/server/app.ts` | ~370 | `bd782dc` (2026-06-21) | composition root | additive: register ONE `app.onError`; no other behavior change |
| `packages/api/src/server/handlers/documents.ts` | ~760 | `bd782dc` (2026-06-21) | per-handler PG catches (23505→200, 23503→404) | NOT modified — its early returns must keep winning over the global handler |
| `packages/api/tests/integration/error-handling.integration.test.ts` (NEW) | 0 | — | (NEW) global onError integration tests | — |
| `CHANGELOG.md` | — | — | public contract | add `[Unreleased] § Added` entry |

### Current callers / dependents

- **Symbol:** `unwrapPgError` (`pg-errors.ts:71` internal) — used by `isUniqueViolation`/`isForeignKeyViolation`. The new `pgErrorCode` reuses it. No external callers of `unwrapPgError` (stays internal).
- **Symbol:** `isUniqueViolation`/`isForeignKeyViolation` — callers: `documents.ts createOrReturnCached` (production) + `pg-errors.test.ts`. NOT changed.
- **Symbol:** `createApp` (`app.ts`) — callers: server entrypoint + every test via `createApp(...)`. Adding `app.onError` is additive (only affects thrown errors that currently 500).

### Domain glossary

- **app.onError** — Hono's global error handler: `app.onError((err, c) => Response)`; catches errors thrown from any handler/middleware.
- **PG error class** — the 5-char SQLSTATE `.code` (23505 unique_violation, 23503 foreign_key_violation, 40001 serialization_failure, 40P01 deadlock_detected).
- **complement-not-replace** — the global handler fires ONLY on errors that reach it; per-handler catches that `return` early are unaffected.
- **transient DB error** — 40001/40P01: retryable by the client; mapped to 503 + Retry-After.

### Architecture boundaries affected

- `pg-error-http.ts` (pure mapping) + `pgErrorCode` live in `persistence/` (infrastructure-adjacent error introspection, same layer as `pg-errors.ts`). The `app.onError` registration lives at the composition root (`app.ts`, interface layer). No core/domain change. DIP respected (`rules/architecture.md § 1-2`).

## Prior Art & Related Work

- **Blueprint:** `knowledge-base/discoveries/blueprints/r4-api-error-handling-blueprint.md` — Q4 (status map), Q5 (complement contract), ADRs D1/D2.
- **Reference (r2r):** `knowledge-base/references/r2r/py/core/main/app.py:67-75` — global exception handler → `JSONResponse(status_code=…)`.
- **Internal:** `packages/api/src/server/persistence/pg-errors.ts:52-92` (cause-walk to reuse); `packages/api/src/server/shared/handler-errors.ts:19` (`jsonErr` envelope shape); `packages/api/src/server/handlers/documents.ts` createOrReturnCached (the per-handler recoveries to preserve).

## Objective

- [ ] `pgErrorCode(err): string | undefined` exported from `pg-errors.ts` (reuses `unwrapPgError`).
- [ ] `mapPgError(err): { status, body, headers? } | null` pure function (null = not a mapped PG error).
- [ ] `app.onError` registered in `createApp`: maps via `mapPgError`; on null re-throws (Hono default 500).
- [ ] Integration tests: each unhandled PG code → 409/422/503 (+Retry-After); regression: documents 23505→200 / 23503→404 still green — `pnpm --filter @usetheo/rag-api test:integration -t "error handling"` exits 0.
- [ ] CHANGELOG updated; full suite + typecheck + lint green — `pnpm -r typecheck && pnpm --filter @usetheo/rag-api lint`.

## ADRs

### D1 — Global app.onError as a complement (safety net), reusing the cause-walk extractor

**Decision:** Add `app.onError` in `createApp` mapping unhandled PG codes via a new `pgErrorCode` (reusing `unwrapPgError`); 23505→409, 23503→422, 40001/40P01→503+Retry-After; non-PG (and unmapped-PG) errors re-thrown to Hono's default 500. Keep ALL existing per-handler catches.

**Rationale:** r2r proves the single-global-handler pattern (`app.py:67-75`); the cause-walk already exists (`pg-errors.ts:52-69`), so the extractor is a 3-line reuse (Unbreakable Rule 9). Complement-not-replace avoids the documented break (a global 23505→409 would turn documents.ts's 200 idempotent recovery into 409).

**Alternatives considered:** (a) replace per-handler catches with the global handler — REJECTED (breaks 200/404 idempotent + FK contracts). (b) server-side transaction retry for 40001/40P01 — REJECTED (out of scope; map to 503+Retry-After so the client retries).

**Consequences:** unhandled PG errors return correct 4xx/5xx instead of 500; per-handler recoveries untouched.

### D2 — Static 4-code map; unknown PG/non-PG → 500 (Hono default)

**Decision:** A static map of exactly the 4 declared codes; anything else → re-throw (Hono default 500).

**Rationale:** KISS/YAGNI — only the roadmap-declared classes are mapped; a broad pg-code table is speculative. Unknown/unexpected → 500 is honest.

**Alternatives considered:** map the full class-22/23/40 surface — REJECTED (YAGNI).

**Consequences:** new codes need an explicit map entry + test (deliberate).

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| A global 23505→409 could shadow a per-handler idempotent recovery if a handler forgot to catch | Medium | Complement contract: per-handler catches return early; regression tests pin documents 200/404 (D1) | implementer |
| 40001/40P01 mapped to 503 but no server-side retry → client must retry | Low | Retry-After header signals retryability; server-side retry is a separate slice (documented) | implementer |
| onError swallowing a non-PG error as 500 differently than today | Low | Non-PG + unmapped-PG errors are RE-THROWN (Hono default), so non-PG behavior is byte-identical to today | implementer |
| Drizzle deepens the cause chain in a future bump | Low | Reuses `unwrapPgError` (MAX_CAUSE_CHAIN_DEPTH=10, already pinned by pg-errors.test.ts) | implementer |

## Unresolved Questions

- Q1 — Should 23503 map to 422 (plan) or 404 (documents.ts maps collection-FK→404)? → Resolved: the per-handler keeps 404 (early return); the GLOBAL default for an UNHANDLED 23503 is 422 (the roadmap spec) — a dangling FK that no handler special-cased is an unprocessable request, not a missing named resource.
- Q2 — Retry-After value for 40001/40P01? → Resolved at plan time: `1` second (transient DB contention resolves fast; mirrors the existing 503 Retry-After:5 for external infra but shorter for DB contention).

## Dependencies

**No new runtime or dev dependencies.** `app.onError` is native to Hono (re-exported via `@hono/zod-openapi`'s `OpenAPIHono`, already a dependency); the PG-code extractor reuses the existing `unwrapPgError` in `pg-errors.ts`. No external layout/error library is added (Unbreakable Rule 9).

| Package | Version (pinned) | Workspace | Used for |
|---|---|---|---|
| `@hono/zod-openapi` | `^0.18.0` | `@usetheo/rag-api` | `OpenAPIHono.onError` (native global error handler) |

`/deps-audit` runs against unchanged manifests; no new CVE surface.

## Dependency Graph

```
Phase 0 (pgErrorCode + mapPgError, pure) ──▶ Phase 1 (app.onError wiring + integration) ──▶ Phase 2 (Integration Validation)
```

---

## Phase 0: pgErrorCode extractor + mapPgError (pure)

**Objective:** the constraint-agnostic code extractor + the pure status map, fully unit-tested.

### T0.1 — `pgErrorCode` + `mapPgError`

#### Objective
Add `export function pgErrorCode(err): string | undefined` to `pg-errors.ts` (reuse `unwrapPgError`) and a pure `mapPgError(err): { status; body; headers? } | null` in `persistence/pg-error-http.ts`.

#### Why this step (action + reasoning)
1. **What this step does** — exposes the generic PG `.code` + a pure mapping the onError handler will call.
2. **Why it is necessary now** — the onError (Phase 1) depends on both; keeping the map pure makes it unit-testable without HTTP (testing.md pyramid; the map is the load-bearing logic).

#### Evidence
`pg-errors.ts:52-69` (`unwrapPgError` to reuse); blueprint Q4 (status map) + Q5 (generic extractor); r2r `app.py:67-75`.

#### Files to edit
```
packages/api/src/server/persistence/pg-errors.ts — add pgErrorCode (reuse unwrapPgError)
packages/api/src/server/persistence/pg-error-http.ts (NEW) — mapPgError pure fn
packages/api/src/server/persistence/pg-error-http.test.ts (NEW) — RED unit tests
```

#### Deep file dependency analysis
- `pgErrorCode` reuses the existing internal `unwrapPgError` (no behavior change to `isUniqueViolation`/`isForeignKeyViolation`).
- `pg-error-http.ts` imports `pgErrorCode`; returns `null` for non-PG / unmapped codes so the caller (onError) can re-throw.

#### Deep Dives
- `mapPgError(err)`: `const code = pgErrorCode(err); switch(code){ '23505'→{status:409,body:{error:'conflict'}}; '23503'→{status:422,body:{error:'foreign_key_violation'}}; '40001'|'40P01'→{status:503,body:{error:'transient_db_error'},headers:{'Retry-After':'1'}}; default→null }`.
- Envelope matches `{error:'snake_case_code', message?}` (handler-errors.ts:19). Body includes a human `message`.
- Edge cases: non-Error input, error without `.code`, deeply-wrapped Drizzle error (covered by the existing cause-walk), unknown code → null.

#### Pseudo-code / Signatures
```pseudocode
pgErrorCode(err): string | undefined  // = unwrapPgError(err)?.code
mapPgError(err):
  code = pgErrorCode(err)
  match code:
    '23505' -> { status:409, body:{error:'conflict', message:'unique constraint violation'} }
    '23503' -> { status:422, body:{error:'foreign_key_violation', message:'referenced row missing'} }
    '40001'|'40P01' -> { status:503, body:{error:'transient_db_error', message:'retry the request'}, headers:{'Retry-After':'1'} }
    _ -> null
# Example: mapPgError({code:'23505'}) => {status:409, body:{error:'conflict',...}}
#          mapPgError(new Error('x'))  => null
```

#### Tasks
1. Add `pgErrorCode` to pg-errors.ts. 2. Add `mapPgError` (pure) in pg-error-http.ts.

#### TDD
```
RED:     test_pgErrorCode_extracts_code_from_wrapped_error() — {cause:{code:'23505'}} → '23505'; plain Error → undefined
RED:     test_mapPgError_23505_to_409() — {code:'23505'} → status 409, body.error 'conflict'
RED:     test_mapPgError_23503_to_422() — {code:'23503'} → status 422
RED:     test_mapPgError_40001_and_40P01_to_503_with_retry_after() — both → 503 + Retry-After '1'
RED:     test_mapPgError_unknown_code_and_non_pg_returns_null() — {code:'22P02'} → null; new Error → null
GREEN:   implement pgErrorCode + mapPgError
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -t "mapPgError|pgErrorCode"
```

#### Concurrency tests
(none — single-threaded) pure functions.

#### Acceptance Criteria
- [ ] `pgErrorCode` extracts code via the cause-walk; `mapPgError` maps the 4 codes + null otherwise — `pnpm --filter @usetheo/rag-api test -t "mapPgError|pgErrorCode"` exits 0.
- [ ] Pass: coverage ≥ 90% on pg-error-http.ts; size ≤ 500; lint clean — `pnpm --filter @usetheo/rag-api lint` exits 0.

#### DoD
- [ ] unit tests green; existing pg-errors.test.ts still green; typecheck clean — `pnpm -r typecheck`.

---

## Phase 1: app.onError wiring + integration

**Objective:** register the global handler; prove unhandled PG codes map correctly + per-handler recoveries stay.

### T1.1 — Register `app.onError` in createApp + integration tests

#### Objective
Register `app.onError` calling `mapPgError`; on a mapped result return `c.json(body, status)` + headers; on null re-throw (Hono default 500).

#### Why this step (action + reasoning)
1. **What this step does** — wires the safety net at the composition root (the wiring triad caller).
2. **Why it is necessary now** — this is the user-visible deliverable (the Goal metric); it must complement, not replace, per-handler catches (D1).

#### Evidence
`app.ts` createApp (no onError today); blueprint Q3 (registration) + Q5 (complement); r2r `app.py:67`.

#### Files to edit
```
packages/api/src/server/app.ts — register app.onError(mapPgError → json | re-throw)
packages/api/tests/integration/error-handling.integration.test.ts (NEW) — RED integration
```

#### Deep file dependency analysis
- `createApp` imports `mapPgError`; registers `app.onError` once. Re-throwing on null preserves Hono's existing 500 for non-PG errors (no behavior change there).
- The integration test injects a stub repository whose method throws a `{code}` error from a handler WITHOUT a local PG catch (e.g., `collectionsRepository.create` → POST /v1/collections), so the error reaches onError.

#### Deep Dives
- `app.onError((err, c) => { const m = mapPgError(err); if (m === null) throw err; const res = c.json(m.body, m.status); for (const [k,v] of Object.entries(m.headers ?? {})) res.headers.set(k,v); return res; })`.
- Invariant: documents.ts 23505→200 / 23503→404 early returns NEVER reach onError (they `return` before throwing) — pinned by regression tests.
- Edge case: an error thrown DURING onError (mapPgError is pure + total, so it won't throw).

#### Pseudo-code / Signatures
```pseudocode
app.onError((err, c) =>
  m = mapPgError(err)
  if m == null: throw err            # Hono default 500 — non-PG unchanged
  res = c.json(m.body, m.status)
  set headers from m.headers
  return res
)
```

#### Tasks
1. Add the onError registration in createApp. 2. Add the integration test with a throwing stub repo.

#### TDD
```
RED:     test_unhandled_23505_maps_to_409() — stub collectionsRepo.create throws {code:'23505'}; POST /v1/collections → 409 {error:'conflict'}
RED:     test_unhandled_23503_maps_to_422() — stub throws {code:'23503'} → 422 foreign_key_violation
RED:     test_unhandled_40001_maps_to_503_retry_after() — stub throws {code:'40001'} → 503 + Retry-After '1'
RED:     test_non_pg_error_still_500() — stub throws new Error('boom') → 500 (Hono default, unchanged)
RED:     test_documents_23505_still_200_idempotent() — regression: documents create race recovery still 200 (per-handler wins)
RED:     test_documents_23503_collection_fk_still_404() — regression: documents FK → 404 (per-handler wins)
GREEN:   register app.onError
REFACTOR: None expected
VERIFY:  THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration -t "error handling|documents"
```

#### Concurrency tests
(none — single-threaded) error mapping is per-request.

#### Acceptance Criteria
- [ ] Unhandled 23505/23503/40001/40P01 → 409/422/503; non-PG → 500; documents 200/404 recoveries unchanged — `pnpm --filter @usetheo/rag-api test:integration -t "error handling|documents"` exits 0.
- [ ] Pass: app.ts net growth < 15 lines; lint clean; coverage ≥ 90% on changed lines — `pnpm --filter @usetheo/rag-api lint` exits 0.

#### DoD
- [ ] integration green; existing documents/collections/members contract tests still green (no regression); typecheck clean — `pnpm -r typecheck`.

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | Generic PG code extractor | T0.1 | pgErrorCode reusing unwrapPgError |
| 2 | Static code→status map (23505→409, 23503→422, 40001/40P01→503) | T0.1 | mapPgError pure fn |
| 3 | Retry-After on transient DB errors | T0.1 | 40001/40P01 → 503 + Retry-After:1 |
| 4 | Global app.onError safety net | T1.1 | registered in createApp |
| 5 | Complement-not-replace (documents 200/404 preserved) | T1.1 | regression tests + re-throw on null |
| 6 | Non-PG errors unchanged (still 500) | T1.1 | re-throw on null |
| 7 | Zero new dependency (Rule 9) | T0.1, T1.1 | Hono-native onError + reuse unwrapPgError |

**Coverage: 7/7 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `THEORAG_PG_URI=... pnpm -r test && pnpm --filter @usetheo/rag-api test:integration` green
- [ ] Zero type errors — `pnpm -r typecheck`
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag-api lint`
- [ ] File-size budget respected (per `rules/architecture.md`); new files ≤ 500
- [ ] CHANGELOG.md updated under `[Unreleased] § Added`
- [ ] Backward compatibility preserved — existing contract/integration tests green; non-PG errors still 500 — `pnpm --filter @usetheo/rag-api test` exits 0
- [ ] Plan-specific: documents 23505→200 + 23503→404 recoveries proven still green (complement) — `pnpm --filter @usetheo/rag-api test:integration -t documents` exits 0
- [ ] Plan archived after `/review` READY_TO_MERGE + PR merge

## Failure scenarios (when I/O external)

The slice maps Postgres faults to HTTP statuses (it does not itself perform I/O beyond the existing handlers). DB failure modes it newly classifies:

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `postgres` (DB) | unique_violation 23505 reaching onError (unhandled) | stub repo throws `{code:'23505'}` | 409 `{error:'conflict'}` |
| `postgres` (DB) | foreign_key_violation 23503 unhandled | stub throws `{code:'23503'}` | 422 `foreign_key_violation` |
| `postgres` (DB) | serialization_failure 40001 / deadlock 40P01 | stub throws `{code:'40001'}` / `{code:'40P01'}` | 503 + `Retry-After: 1` |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** validate the global handler + the complement contract in a real workload.

### Execution
```
THEORAG_PG_URI="postgresql://therag:therag@localhost:5433/therag" pnpm -r test
THEORAG_PG_URI="postgresql://therag:therag@localhost:5433/therag" pnpm --filter @usetheo/rag-api test:integration
pnpm -r typecheck
pnpm --filter @usetheo/rag lint && pnpm --filter @usetheo/rag-api lint
```

### Acceptance Criteria
- [ ] All suites green (unit + contract + integration) — `pnpm -r test && pnpm --filter @usetheo/rag-api test:integration` exits 0
- [ ] Coverage ≥ 90% on changed files — `pnpm -r coverage` ≥ 90
- [ ] Zero type errors / lint warnings — `pnpm -r typecheck && pnpm --filter @usetheo/rag-api lint`
- [ ] Each unhandled PG code → its mapped status; documents 200/404 recoveries green; non-PG → 500 — `pnpm --filter @usetheo/rag-api test:integration -t "error handling|documents"` exits 0
- [ ] Failure scenarios green — all three DB rows exercised — `pnpm --filter @usetheo/rag-api test:integration -t "error handling"` exits 0

### If Validation Fails
1. Separate plan-caused from pre-existing. 2. Fix plan-caused. 3. Re-run. 4. Log pre-existing in the PR.
