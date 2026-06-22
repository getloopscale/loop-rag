# Blueprint: Global app.onError for Postgres error classes (`r4-api-error-handling`)

> **Version 1.0** — Synthesizes how r2r registers a single global FastAPI exception handler mapping exceptions → HTTP status (`app.py:67-75`) and how this project already classifies PG errors per-handler (`pg-errors.ts` cause-walk + `documents.ts` 23505→200 / 23503→404 early returns), to lock the design of a Hono `app.onError` SAFETY NET that maps UNHANDLED Postgres errors (23505→409, 23503→422, 40001/40P01→503+Retry-After) without overriding the per-handler business-logic recoveries. Zero new deps (`app.onError` is Hono-native). Complement, never replace.

**Slug:** `r4-api-error-handling`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r4-api-error-handling-plan.md`
**Owner:** paulohenriquevn
**Generated:** 2026-06-21 via discover
**Confidence verdict:** SHIPPABLE_WITH_CAVEATS

## Context

`app.ts` registers no `app.onError`; unhandled PG errors bubble as generic 500. `pg-errors.ts` already walks the error cause-chain (`MAX_CAUSE_CHAIN_DEPTH=10`, `pg-errors.ts:52-69`) and exposes constraint-specific `isUniqueViolation`/`isForeignKeyViolation` (`pg-errors.ts:71,82`) but NOT a generic code extractor. `documents.ts createOrReturnCached` catches 23505→200 (idempotent race) + 23503 collection-FK→404 with early returns. The global handler must fire ONLY on errors that reach it (complement).

## Objective

Lock the onError design, the generic `pgErrorCode` extractor, the code→status map, the Retry-After policy, the envelope, and the complement-not-replace contract.

---

## Coverage Corner 1 — Integration Tests

### r2r (Q1)

r2r asserts error→status at the SDK/HTTP boundary: `test_unauthorized_chunk_access` asserts `status_code == 403`, `test_delete_chunk` asserts `404` after delete (`.claude/knowledge-base/references/r2r/py/tests/integration/test_chunks.py:158-174,133-139`). The transferable shape: drive the public route, assert the HTTP status + error body — exactly how our contract/integration tests assert (`.toBe(409)` etc.). For the global mapping we add tests that raise an UNHANDLED pg code (via a stub repo that throws a `{code:'23505'}` error from a handler WITHOUT a local catch) and assert the global 409/422/503.

---

## Coverage Corner 2 — Dependencies

### r2r global handler deps (Q2)

r2r's handler is framework-native: `@self.app.exception_handler(R2RException)` + `JSONResponse` from FastAPI (`.claude/knowledge-base/references/r2r/py/core/main/app.py:4,67-70`) — zero extra deps. The Hono equivalent `app.onError((err, c) => …)` is likewise **framework-native** — `@hono/zod-openapi`'s `OpenAPIHono` inherits Hono's `onError`. **Zero new runtime/dev dependencies** for this slice (Unbreakable Rule 9). The generic pg-code extractor reuses the existing `unwrapPgError` cause-walk (`pg-errors.ts:52-69`).

---

## Coverage Corner 3 — Tools

### Registration ordering (Q3)

r2r registers exception handlers on the app instance during app construction, independent of router inclusion order (`.claude/knowledge-base/references/r2r/py/core/main/app.py:67`) — global handlers catch from any route regardless of registration order. For Hono, `app.onError` is a single registration on the `OpenAPIHono` instance; it catches thrown errors from any handler. Placement: in `createApp` (composition root, `packages/api/src/server/app.ts`) — order vs route registration does not matter for onError (unlike middleware), but registering it early (right after `new OpenAPIHono()`) is the clearest convention.

---

## Coverage Corner 4 — Techniques

### Technique 1 — Global exception → HTTP status mapping (Q4)

| Project | Approach | Citation |
|---|---|---|
| r2r | `@app.exception_handler(R2RException)` → `JSONResponse(status_code=exc.status_code, content={message, error_type})` | `.claude/knowledge-base/references/r2r/py/core/main/app.py:67-75` |
| this project (target) | `app.onError((err, c) => { const code = pgErrorCode(err); if (code) return c.json({error, message}, mapPgCodeToStatus(code)) ; throw err /* or 500 */ })` | new — mirrors r2r, Hono-native |

**Status map (the slice's contract):** `23505` unique_violation → **409** `{error:'conflict'}`; `23503` foreign_key_violation → **422** `{error:'foreign_key_violation'}`; `40001` serialization_failure + `40P01` deadlock_detected → **503** `{error:'transient_db_error'}` + `Retry-After: 1`. Any non-PG error → re-thrown / generic 500 (Hono default), so existing behavior is unchanged for non-PG errors. Envelope: the project's `{error:'snake_case_code', message}` (matches `jsonErr`, `shared/handler-errors.ts:19`).

### Technique 2 — Complement-not-replace contract (Q5)

| Per-handler catch | Status | MUST be preserved | Citation |
|---|---|---|---|
| 23505 SHA256 idx → re-query → 200 idempotent | 200 | YES — early return BEFORE bubble; global handler never sees it | `packages/api/src/server/handlers/documents.ts` createOrReturnCached |
| 23505 idempotency idx → 200 cached-via-idempotency-key | 200 | YES | `documents.ts` createOrReturnCached |
| 23503 collection FK → 404 collection_not_found | 404 | YES | `documents.ts` createOrReturnCached |

The global handler is reached ONLY when a handler does NOT catch the PG error locally (e.g., a future/other handler, or a 23505 on a constraint documents.ts doesn't special-case). The generic extractor needed: `export function pgErrorCode(err: unknown): string | undefined` (reuse `unwrapPgError`, return `.code`). The per-handler helpers (`isUniqueViolation(err, constraint)`) stay for the constraint-specific recoveries; the global handler uses the constraint-agnostic `pgErrorCode`.

---

## Cross-cutting Comparison

| Dimension | r2r | this project (target) |
|---|---|---|
| Global handler | FastAPI `@app.exception_handler` (`app.py:67`) | Hono `app.onError` (new, native) |
| Mapping source | `exc.status_code` on custom exceptions | PG `.code` → static map (23505/23503/40001/40P01) |
| Per-handler vs global | global-only | per-handler recoveries + global safety net (complement) |
| Deps | framework-native | framework-native (zero new) |

## ADRs

### D1 — Global `app.onError` as a complement (safety net), reusing the cause-walk extractor

**Decision:** Add a Hono `app.onError` in `createApp` that maps unhandled PG codes via a new generic `pgErrorCode(err)` (reusing `unwrapPgError`); 23505→409, 23503→422, 40001/40P01→503+Retry-After; non-PG errors re-thrown to Hono's default. Keep ALL existing per-handler catches (documents.ts 200/404) — they return early and never reach onError.

**Rationale:** r2r proves the single-global-handler pattern (`app.py:67-75`); the project already has the cause-walk (`pg-errors.ts:52-69`) so the extractor is a 3-line reuse (Unbreakable Rule 9). Complement-not-replace avoids the documented break (a naive global 23505→409 would turn documents.ts's 200 idempotent recovery into 409 — Q5).

**Alternatives considered:** (a) replace per-handler catches with the global handler — REJECTED (breaks 200/404 idempotent + FK contracts). (b) add transaction retry for 40001/40P01 — REJECTED (out of scope; the slice maps to 503+Retry-After so the CLIENT retries; server-side retry is a separate slice — Drawback).

**Consequences:** any unhandled PG error now returns a correct 4xx/5xx instead of 500; clients get Retry-After on transient DB errors; the per-handler recoveries are untouched.

### D2 — Static code→status map (no over-generalization)

**Decision:** A small static map of the 4 declared codes; unknown PG codes fall through to 500 (Hono default).

**Rationale:** KISS/YAGNI — only the 4 roadmap-declared classes are mapped; adding a broad pg-code table would be speculative. Unknown codes as 500 is honest (the error IS unexpected).

**Alternatives considered:** map the full Postgres class-22/23/40 surface — REJECTED (YAGNI; the 4 declared codes cover the real cases).

**Consequences:** future codes need an explicit map entry (+ test); deliberate.

## Recommendations for the project

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | Add `export function pgErrorCode(err): string \| undefined` to `pg-errors.ts` reusing `unwrapPgError` | Q5, D1, Rule 9 | HIGH |
| 2 | Add a `mapPgError(err)` → `{status, body} \| null` pure function (null = not a mapped PG error) in a new `persistence/pg-error-http.ts` | Q4, D1, D2, architecture.md | HIGH |
| 3 | Register `app.onError` in `createApp` calling `mapPgError`; on null, re-throw (Hono default 500) | Q3, D1, architecture.md § interface | HIGH |
| 4 | 40001/40P01 → 503 + `Retry-After: 1` header | Q4, D1 | HIGH |
| 5 | Tests: a stub repo throwing each PG code from an UNHANDLED handler path → assert 409/422/503; + regression that documents.ts 23505→200 / 23503→404 STILL hold | Q1, Q5, testing.md | HIGH |
| 6 | DEFER server-side transaction retry for 40001/40P01 (client retries via Retry-After) | D1 | LOW |

## Blocked questions (if any)

(none — Q1–Q5 answered with citations.)

## Halt-loop progress (audit trail)

- Iterations used: 1 (single-pass; references pre-verified)
- Questions answered: 5 / 5
- Coverage corners populated: 4 / 4
- Citations verified: r2r app.py:67-75, test_chunks.py:133-174; project pg-errors.ts:52-92, documents.ts createOrReturnCached, handler-errors.ts:19

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/r4-api-error-handling-plan.md`
- Existing: `packages/api/src/server/persistence/pg-errors.ts`, `packages/api/src/server/shared/handler-errors.ts`, `packages/api/src/server/handlers/documents.ts`, `packages/api/src/server/app.ts`
- Reference: `.claude/knowledge-base/references/r2r/py/core/main/app.py`
- Project rules: `.claude/rules/architecture.md`, `.claude/rules/testing.md`
