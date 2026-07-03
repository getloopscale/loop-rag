---
slug: fix-url-fetch-typed-error
created_at: 2026-07-03
goal: Make POST /v1/documents/url and PUT /v1/documents/:id/url return a typed 5xx/4xx on any upstream fetch failure so a failing URL never yields an unhandled 500, verified by contract tests asserting 502 (not 500) for a rejecting fetch and a live re-run of issue #68's repro.
issue: 68
---

# Plan: fix-url-fetch-typed-error (issue #68)

## Goal

Make `POST /v1/documents/url` and `PUT /v1/documents/:id/url` return a **typed** error on any upstream fetch failure (network/TLS/DNS/timeout, non-2xx, oversized body) so a failing URL never surfaces as an unhandled `500 Internal Server Error` — verified by contract tests asserting the routes return `502` (not `500`) when the fetch rejects, plus a live re-run of the issue-#68 repro showing a typed body instead of `TypeError: fetch failed`.

## Context

Issue #68 (found in the live REST journey sweep, build `cacb0f2` / rc.54): `POST /v1/documents/url` returns `500 Internal Server Error` with `[app.onError] unhandled error: [TypeError: fetch failed]` whenever the server-side fetch fails. Root cause pinpointed: the fetch call-sites at `documents.ts:468-470` (POST) and `documents.ts:712-714` (PUT) are **not** wrapped in a `try/catch` — the SSRF guard above them IS (returns typed `422 url_unsafe`), but the fetch itself is not. `fetchPinned` (`documents.ts:230`) throws **generic `Error`** for non-2xx (`fetch failed: {status}`) and size-exceeded, and the underlying `fetchWithPinnedDns` network rejection (undici `TypeError: fetch failed`) propagates raw. All three reach Hono's global `onError` → 500. This violates `rules/error-handling.md` §2 (validate/handle at the boundary; typed errors; never leak an unhandled exception).

## Baseline Context

### Files that will be touched

| File | LoC today | Last sha | Role | Change |
|---|---|---|---|---|
| `packages/api/src/server/handlers/documents.ts` | 734 | `77c46fe` (2026-07-03) | documents routes + `fetchPinned` helper | add `UrlFetchError` + `fetchDocumentContent` wrapper + `urlFetchErrorResponse` mapper; wrap both fetch call-sites; upgrade `fetchPinned` to typed throws |
| `packages/api/tests/contract/documents.contract.test.ts` | (existing) | — | HTTP-level contract tests (inject `fetcher` via `registerDocumentsRoutes`) | RED tests: rejecting fetcher → 502 for POST + PUT |
| `packages/api/src/server/handlers/documents.ts` (unit test sibling) | — | — | unit test for `fetchPinned` typed throws | RED: non-2xx → `UrlFetchError` kind `upstream_status`; oversized → kind `too_large` |
| `CHANGELOG.md` | — | — | public contract | `[Unreleased] § Fixed` entry |

### Current callers of the changed symbols

- `fetchPinned` — called ONLY at `documents.ts:470` (POST) and `documents.ts:714` (PUT). No external callers (module-private `async function`).
- `deps.fetcher` — optional injected seam (`documents.ts:123 readonly fetcher?: (url: string) => Promise<string>`), used by both handlers as the test-injection path.
- Contract harness: `registerDocumentsRoutes(app, { repository, queue, fetcher })` (`documents.contract.test.ts:298-301`) — the seam for hermetic RED tests.

### Architecture boundaries

`documents.ts` is an interface-layer handler (Hono routes). The typed error `UrlFetchError` is a boundary error (mirrors the existing `UrlSafetyError`, `webhooks/url-safety.ts:193`). Per `rules/architecture.md`, the handler validates/handles at the boundary and never leaks a raw infrastructure exception. No inward/domain change; no new module.

### Glossary

- **`fetchPinned`** — DNS-pinned server-side fetch (SSRF-safe) returning the URL body as text, with a `MAX_FETCH_BYTES` cap.
- **`UrlSafetyError`** — existing typed boundary error for SSRF rejections (the pattern this fix mirrors).
- **pinned URL** — a URL whose DNS was resolved + validated public BEFORE fetch (TOCTOU-safe).

## Prior Art & Related Work

- **Internal (authoritative):** `rules/error-handling.md` §2 (typed errors, fail-fast at boundary, never swallow/never leak) + §5 anti-patterns; `rules/testing.md` §4.1 (negative case asserts the *specific typed error*, not merely "it throws").
- **Internal pattern to mirror:** `packages/api/src/server/webhooks/url-safety.ts:193` `UrlSafetyError` (`readonly reason` + `readonly detail` + `Object.setPrototypeOf` + `this.name`) — and its handler usage at `documents.ts:457-462` returning `422 url_unsafe`. The fix reuses this exact shape for `UrlFetchError`.
- No external prior art warranted: this is a self-contained error-handling boundary fix against our own rule. A `/discover` blueprint would fabricate external citations for a problem our own `error-handling.md` already specifies (Rule 3 honesty) — so DISCOVER is the internal current-state analysis above, not an external research cycle.

## ADRs

### ADR-1: A typed `UrlFetchError` + boundary mapper, mirroring `UrlSafetyError`

**Decision:** Introduce `UrlFetchError extends Error` with a discriminating `kind` (`'network' | 'upstream_status' | 'too_large'`) + optional `status`/`detail`. A `fetchDocumentContent(deps, pinned, safeUrl)` wrapper is the single fetch entry that ONLY throws `UrlFetchError`. A shared `urlFetchErrorResponse(c, err)` maps it to the HTTP response. Both handlers wrap the fetch in `try/catch(UrlFetchError)`.

**Alternatives rejected:**
- *(A) Catch the raw `Error` at each handler and return 500-with-a-message.* Rejected — untyped string-matching on `Error.message` is the anti-pattern `error-handling.md` §5 forbids; a 500 for an expected upstream failure is semantically wrong.
- *(B) A global `onError` special-case for `TypeError: fetch failed`.* Rejected — brittle (message-sniffing), leaks fetch semantics into the global handler, and cannot distinguish non-2xx/size from network. DIP/SRP violation.
- *(C) Return the SSRF `422 url_unsafe` shape for fetch failures too.* Rejected — conflates "you gave an unsafe URL" (client fault, 422) with "the upstream is unreachable/failing" (gateway fault, 502). Different causes, different codes.

### ADR-2: Status-code semantics — 502 for network/upstream, 413 for oversized

**Decision:** network/TLS/DNS/timeout/connection failure → `502 url_fetch_failed`; non-2xx upstream → `502 url_fetch_failed` with `upstream_status`; body exceeds `MAX_FETCH_BYTES` → `413 url_content_too_large`.

**Alternatives rejected:**
- *(A) 400/422 for everything.* Rejected — a reachable-but-failing upstream is not a client input error; 502 is the correct gateway-failure semantics. Size-exceeded is specifically 413.
- *(B) 504 for timeouts specifically.* Deferred — undici surfaces timeouts as generic `fetch failed`; distinguishing 504 vs 502 reliably needs cause-inspection not worth the complexity now (YAGNI). Documented in Unresolved Questions.

## Dependency Graph

```
Phase 1 (UrlFetchError + fetchDocumentContent wrapper + fetchPinned typed throws)
   └─▶ Phase 2 (wire both handlers: try/catch → urlFetchErrorResponse)
          └─▶ Phase 3 (integration/live evidence: issue-#68 repro returns typed error)
```

## Phase 1: Typed error + fetch wrapper

### T1.1 — `UrlFetchError` + `fetchDocumentContent` + `fetchPinned` typed throws

#### Objective
A single fetch entry that only ever throws the typed `UrlFetchError`.

#### Why this step (action + reasoning)
1. **What:** add `UrlFetchError extends Error` (`kind`, `status?`, `detail?`) mirroring `UrlSafetyError`; add `fetchDocumentContent(deps, pinned, safeUrl)` that runs `deps.fetcher ?? fetchPinned` and converts ANY thrown error into `UrlFetchError` (a `deps.fetcher`/network rejection → `kind:'network'`); upgrade `fetchPinned` to throw `UrlFetchError` (`kind:'upstream_status'` with `status`, `kind:'too_large'`) instead of generic `Error`.
2. **Why now:** the typed error is the contract Phase 2 maps at the boundary; without it the handler cannot distinguish cause → code.

#### Files to edit
```
packages/api/src/server/handlers/documents.ts — add UrlFetchError, fetchDocumentContent, upgrade fetchPinned (NEW symbols)
packages/api/src/server/handlers/documents.fetch.test.ts — NEW unit test (fetchDocumentContent + fetchPinned typed throws)
```

#### Deep file dependency analysis
`fetchPinned` is module-private, only called by the two handlers → safe to change its throw type. `fetchDocumentContent` centralizes the `deps.fetcher ? : fetchPinned` branch that is duplicated at 468-470 and 712-714 (DRY). To unit-test `fetchPinned`'s non-2xx/size branches, add an optional injected `fetchImpl` param (a minimal DIP seam, defaulting to `fetchWithPinnedDns`) so the test drives a fake Response without network.

#### TDD

RED: test_fetchDocumentContent_wraps_fetcher_rejection_as_UrlFetchError_network() — inject a fetcher that rejects → assert throws `UrlFetchError` with `kind==='network'`.
RED: test_fetchPinned_throws_UrlFetchError_upstream_status_on_non_2xx() — injected fetchImpl returns `{ok:false,status:503}` → `UrlFetchError` `kind==='upstream_status'` `status===503`.
RED: test_fetchPinned_throws_UrlFetchError_too_large_on_oversize() — content-length > max → `UrlFetchError` `kind==='too_large'`.
RED: test_fetchDocumentContent_returns_content_on_success() — fetcher resolves "hi" → returns "hi" (happy path unchanged).
GREEN: implement the typed error + wrapper + fetchPinned upgrade.
REFACTOR: dedupe the two call-sites onto `fetchDocumentContent`.
VERIFY: `pnpm --filter @usetheo/rag-api test documents.fetch`

#### Concurrency tests
(none — single-threaded) — no shared mutable state; each fetch is request-scoped.

#### Acceptance Criteria
- [ ] `UrlFetchError` mirrors `UrlSafetyError` (typed `kind`, `Object.setPrototypeOf`, `name`) — asserted by the unit test's `instanceof` + `kind` checks.
- [ ] `fetchPinned` throws `UrlFetchError` (never generic `Error`) for non-2xx + oversize — asserted.
- [ ] `fetchDocumentContent` converts a rejecting fetcher into `UrlFetchError` kind `network`; happy path returns content unchanged — asserted.
- [ ] `pnpm -r lint` zero new warnings; file ≤ 800 lines (documents.ts is large; net delta small).

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test documents.fetch` green + `pnpm -r typecheck` green.

## Phase 2: Wire both handlers to the typed boundary response

### T2.1 — POST /v1/documents/url + PUT /v1/documents/:id/url return typed errors

#### Objective
A failing fetch yields `502`/`413`, never a 500 or an unhandled throw, on BOTH routes.

#### Why this step (action + reasoning)
1. **What:** replace the raw `const content = deps.fetcher ? … : fetchPinned(…)` at 468-470 and 712-714 with `try { content = await fetchDocumentContent(deps, pinned, safeUrl) } catch (err) { if (err instanceof UrlFetchError) return urlFetchErrorResponse(c, err); throw err }`. Add the shared `urlFetchErrorResponse(c, err)` mapper (network/upstream_status → 502 `url_fetch_failed` [+`upstream_status`]; too_large → 413 `url_content_too_large`).
2. **Why now:** this is the fix issue #68 asks for; Phase 1 gave it the typed contract.

#### Files to edit
```
packages/api/src/server/handlers/documents.ts — wrap both fetch call-sites + add urlFetchErrorResponse
packages/api/tests/contract/documents.contract.test.ts — RED contract tests (both routes)
```

#### Deep file dependency analysis
Both handlers already `try/catch` the SSRF guard and return typed 422 — the new fetch `try/catch` is the symmetric boundary handling immediately after. The `throw err` for a non-`UrlFetchError` preserves fail-loud on genuinely unexpected errors (never swallow — `error-handling.md` §2).

#### TDD

RED: test_post_url_returns_502_not_500_when_fetch_rejects() — `registerDocumentsRoutes(app,{repository,queue,fetcher:()=>Promise.reject(new Error('boom'))})`; POST /v1/documents/url → status 502, body `{error:'url_fetch_failed'}` (NOT 500).
RED: test_put_url_returns_502_not_500_when_fetch_rejects() — same for PUT /v1/documents/:id/url on an existing doc.
RED: test_post_url_returns_413_when_content_too_large() — fetcher that throws `UrlFetchError` kind `too_large` (or a fetchImpl oversize) → 413 `url_content_too_large`.
GREEN: wrap both call-sites + urlFetchErrorResponse.
REFACTOR: none expected (mapper is shared).
VERIFY: `pnpm --filter @usetheo/rag-api test documents.contract`

#### Concurrency tests
(none — single-threaded).

#### Acceptance Criteria
- [ ] POST /v1/documents/url with a rejecting fetch → `502 url_fetch_failed` (asserted, NOT 500).
- [ ] PUT /v1/documents/:id/url with a rejecting fetch → `502 url_fetch_failed` (asserted, NOT 500).
- [ ] Oversized content → `413 url_content_too_large` (asserted).
- [ ] The happy-path URL ingest (fetcher resolves) still returns the prior 201/202 (no regression) — asserted by the existing url tests staying green.
- [ ] Secret hygiene: the error body never echoes credentials/userinfo (userinfo already stripped pre-fetch).

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test` green (unit+contract); `pnpm -r typecheck` + `pnpm -r lint` clean; CHANGELOG `[Unreleased] § Fixed` updated.

## Phase 3: Live evidence (issue #68 repro)

### T3.1 — Re-run the issue-#68 repro against the real server; typed body, not 500

#### Objective
Prove the fix on the real running server with the exact repro that produced the 500.

#### Why this step (action + reasoning)
1. **What:** boot the real API (real Postgres + queue), POST /v1/documents/url with a URL whose fetch fails in this environment (the undici-TLS `example.com` case from the issue), and capture that the response is `502 url_fetch_failed` with `[app.onError]` NO LONGER logging an unhandled error.
2. **Why now:** the mandate requires live evidence of 100% functional; the contract tests prove the logic, this proves the wired server.

#### Files to edit
```
(none — evidence capture only; recorded in the implementation summary)
```

#### TDD
RED: (manual live) the pre-fix server returns 500 `Internal Server Error` (already captured in issue #68).
GREEN: (manual live) the post-fix server returns `502 {"error":"url_fetch_failed",...}` and the server log shows NO `[app.onError] unhandled error` for that request.
VERIFY: curl repro + `grep -c 'app.onError] unhandled' server.log` for the request window == 0.

#### Concurrency tests
(none — single-threaded).

#### Acceptance Criteria
- [ ] Live POST /v1/documents/url (failing upstream) → HTTP 502 with typed body (evidence captured).
- [ ] Server log shows NO unhandled-error line for that request (evidence captured).

#### DoD
- [ ] Evidence pasted into `knowledge-base/implementations/fix-url-fetch-typed-error-implementation.md`.

## Coverage Matrix

| Goal / issue claim | Task(s) |
|---|---|
| Fetch failure → typed error, not 500 (POST) | T1.1, T2.1, T3.1 |
| Fetch failure → typed error, not 500 (PUT) | T1.1, T2.1 |
| Non-2xx upstream → typed 502 with status | T1.1, T2.1 |
| Oversized body → typed 413 | T1.1, T2.1 |
| Happy path unchanged (no regression) | T2.1 (existing url tests green) |
| Live repro proves the fix | T3.1 |

## Failure scenarios

External I/O touched: **HTTP client (server-side URL fetch via undici / `fetchWithPinnedDns`)**.

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| Upstream HTTP (URL fetch) | Network/TLS/DNS/timeout/connection reset | inject `fetcher` that rejects (contract) | `502 url_fetch_failed`; cursor/no partial write; typed error, logged with context, NOT unhandled |
| Upstream HTTP | Non-2xx response (4xx/5xx) | injected `fetchImpl` returns `{ok:false,status}` (unit) | `502 url_fetch_failed` with `upstream_status` |
| Upstream HTTP | Body exceeds `MAX_FETCH_BYTES` | content-length/byte-length > max (unit) | `413 url_content_too_large` |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| `documents.ts` is already 734 LoC; adding code grows a large file | Low | net delta is small (~40 lines); the DRY `fetchDocumentContent` wrapper removes duplicated branches, partially offsetting; a future split of documents.ts is out of scope (YAGNI) | impl |
| Behavior change: callers that (wrongly) relied on the 500 now get 502 | Low | 500→502 for a failing upstream is strictly more correct; no client contract documented the 500; CHANGELOG `Fixed` notes it | impl |
| Distinguishing 504 (timeout) from 502 not done | Low | documented in Unresolved Questions; undici surfaces timeouts as generic `fetch failed`, so 502 is the honest single code now | impl |

## Unresolved Questions

- Should a fetch **timeout** map to `504 Gateway Timeout` rather than `502`? Deferred — undici reports timeouts as generic `TypeError: fetch failed` without a stable discriminator; reliably splitting 504 vs 502 needs cause-code inspection not justified now (YAGNI). Revisit if callers need the distinction.

## Global DoD

- [ ] All phase DoDs green.
- [ ] `pnpm --filter @usetheo/rag-api test` (unit+contract) + `test:integration` green; `pnpm -r typecheck` + `pnpm -r lint` clean.
- [ ] `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}.
- [ ] Live issue-#68 repro returns typed 502 (evidence captured); no unhandled-error log.
- [ ] CHANGELOG `[Unreleased] § Fixed` updated referencing #68.
- [ ] `/review` = READY_TO_MERGE; issue #68 commented with the fix + evidence.

## Final Phase: Integration Validation

Run the full suite (unit + contract + integration against real Postgres) + the live repro. The plan is not complete until the failing-upstream chaos path returns a typed error on both routes and the existing happy-path url tests stay green.
