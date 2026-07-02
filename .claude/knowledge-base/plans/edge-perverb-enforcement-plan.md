---
slug: edge-perverb-enforcement
milestone_id: M11
roadmap: ROADMAP-edge-integration.md
created_at: 2026-07-01
goal: Mount `requireScopeOnPrincipal('rag:read'|'rag:write'|'rag:delete')` on every data route (all 9 data register functions incl. the currently-ungated webhook_endpoints) and prove completeness with a router-enumerating test that FAILS the build on any ungated `/v1/*` route — verified by a green scope×verb matrix + completeness suite and `pnpm -r test`/`typecheck`/`lint`.
---

# Plan: Per-verb scope enforcement (CWE-441 data half) — M11 (edge-integration)

> **v1.1** (2026-07-01) — absorbed `/edge-case-plan` EC-1 MUST FIX: T3.1/T3.2 build the app with injected
> `retriever`+`embedder` stubs (`createApp({ retriever: makeStubRetriever(), embedder: createStubEmbedder({ dimensions: 1536 }) })`)
> so the CONDITIONALLY-registered routes (retrievals/answers/answers-stream, `app.ts:494-509`) mount and are
> proven by the completeness + matrix tests. EC-2/EC-3 folded into T3.1 TDD; EC-4 documented. See
> `.claude/knowledge-base/reviews/edge-perverb-enforcement-plan-edge-cases-2026-07-01.md`.
>
> **v1.0** (2026-07-01) — from blueprint `.claude/knowledge-base/discoveries/blueprints/edge-perverb-enforcement-blueprint.md` (SHIPPABLE 98.3).

## Goal

Mount `requireScopeOnPrincipal('rag:read'|'rag:write'|'rag:delete')` on EVERY theo-rag data route (all 9
data register functions, incl. the currently-ungated `/v1/webhook_endpoints`), keep the 3 admin surfaces
on `requireRole('admin')`, and prove completeness with a router-enumerating test that FAILS the build if
any concrete `/v1/*` route lacks a scope guard or a role/exempt allowlist entry — the application half of
CWE-441 — verified by a green scope×verb matrix + completeness suite + `pnpm -r test`/`typecheck`/`lint`.

## Context

ROADMAP-edge-integration.md § M11 (deps M10, merged) is the CWE-441 application half. The DISCOVER cycle
produced `.claude/knowledge-base/discoveries/blueprints/edge-perverb-enforcement-blueprint.md` (SHIPPABLE
98.3), which resolved: copy theo-memory `requireScopeOnPrincipal` (`middleware.ts:80-97`, Rule 9); apply
it inline per route inside each `registerXRoutes(app,…)` (mirroring the existing `requireRole('admin')`
precedent at `analytics.ts:65`); the complete route→verb table (verb by SEMANTICS — retrievals/answers/
answers-stream are POST but `rag:read`); the 3 admin surfaces STAY `requireRole('admin')` (analytics NOT
downgraded); and a router-completeness test using a `SCOPE_GUARD_MARKER` symbol + allowlist. This plan
implements the blueprint's 6 Recommendations. Decisions resolved upstream (blueprint ADRs D1–D3).

## Baseline Context

### Files that will be touched

| File | LoC today | Role |
|---|---|---|
| `packages/api/src/server/middleware/auth.ts` | ~130 | Add `requireScopeOnPrincipal` + `SCOPE_GUARD_MARKER` beside `requireRole` |
| `packages/api/src/server/middleware/auth.test.ts` | ~120 | Unit-test the 403 body + marker presence |
| `packages/api/src/server/handlers/collections.ts` | ~210 | Gate 5 routes per verb |
| `packages/api/src/server/handlers/documents.ts` | ~740 | Gate 10 routes per verb |
| `packages/api/src/server/handlers/documents-content.ts` | ~150 | Gate 3 routes (incl. `PUT /file`→write) |
| `packages/api/src/server/handlers/elements.ts` | ~60 | Gate 2 GET routes → read |
| `packages/api/src/server/handlers/chunks.ts` | ~130 | Gate 2 GET routes → read |
| `packages/api/src/server/handlers/retrievals.ts` | ~140 | Gate `POST /v1/retrievals` → read (semantics) |
| `packages/api/src/server/handlers/answers.ts` | ~150 | Gate `POST /v1/answers` → read (semantics) |
| `packages/api/src/server/handlers/answers-stream.ts` | ~210 | Gate `POST /v1/answers/stream` → read (semantics) |
| `packages/api/src/server/handlers/webhooks.ts` | ~140 | Gate 6 routes per verb (currently ZERO authz) |
| `packages/api/tests/contract/per-verb-scope.contract.test.ts` (NEW) | 0 | scope×verb matrix |
| `packages/api/tests/contract/router-scope-completeness.test.ts` (NEW) | 0 | enumerate app.routes + marker self-test |

### Reference (read-only) — verified

| Reference | path:line | Proves |
|---|---|---|
| Guard to copy | `theo-memory/packages/api/src/server/auth/middleware.ts:80-97` | `requireScopeOnPrincipal` shape + `INSUFFICIENT_SCOPE {required, actual}` |
| Role precedent (mirror) | `packages/api/src/server/handlers/analytics.ts:65` | inline `requireRole('admin')` per-route mount |
| Scope model (M10) | `packages/api/src/server/auth/scope-hierarchy.ts` | `scopeSatisfies`, `RAG_DATA_SCOPES` |
| requireRole to sit beside | `packages/api/src/server/middleware/auth.ts:51-62` | the twin to mirror |

### Current callers / dependents — verified

- Route inventory enumerated in the blueprint § Corner 4b (all 9 data register functions + 3 admin surfaces).
- `getPrincipal(c)` (`middleware/auth.ts:29`) returns `Principal.scopes` (M10) — the guard reads it.
- `webhooks.ts:80-130` — 6 routes with ZERO authz today (real open hole M11 closes).
- The register functions are invoked in `app.ts:424-515` AFTER `app.use('/v1/*', bearerAuth(authVerifier))` (`app.ts:418`), so the Principal is resolved before any guard runs.

### Domain glossary

| Term | Definition |
|---|---|
| `requireScopeOnPrincipal(verb)` | Hono middleware: 403 `INSUFFICIENT_SCOPE {required, actual}` unless `scopeSatisfies(principal.scopes, verb)`. |
| `SCOPE_GUARD_MARKER` | An exported unique symbol set as a property on the guard handler so the completeness test can detect it in `app.routes`. |
| verb-by-semantics | retrievals/answers/answers-stream are POST but read the corpus → `rag:read` (not write). |
| completeness allowlist | `{/v1/healthz, /v1/openapi.json}` (exempt) ∪ `{/v1/members, /v1/api_keys, /v1/analytics}` (role-gated). |

### Architecture boundaries affected

- Auth middleware is API-layer (`.claude/rules/architecture.md`). `requireScopeOnPrincipal` is a pure Hono middleware reading the already-resolved Principal — no new I/O, no layer inversion. Guards mount inside the API-layer register functions.

## Prior Art & Related Work

- Internal blueprint `.claude/knowledge-base/discoveries/blueprints/edge-perverb-enforcement-blueprint.md` (design source; 4 corners + 3 ADRs).
- Reference: theo-memory Model-B `requireScopeOnPrincipal` (`middleware.ts:80-97`) — copied verbatim (Rule 9).
- In-repo precedent: `requireRole('admin')` inline per-route (`analytics.ts:65`, `api-keys.ts:56`, `members.ts:63`) is the exact mount pattern the scope guard mirrors. M10 `scope-hierarchy.ts` is the model consumed here.

## ADRs

### D1 — Copy theo-memory `requireScopeOnPrincipal` verbatim (prefix swap)

**Decision:** copy `middleware.ts:80-97` with `memory:`→`rag:`; 403 `INSUFFICIENT_SCOPE {required, actual}`, mounted after `bearerAuth`.

**Rationale:** production-validated (#77); re-deriving invites drift (Rule 9). It is the scope-axis twin of the existing `requireRole` in the same file.

**Alternatives considered:** a generic policy engine (rejected — YAGNI, one axis); reuse `requireRole` for scopes (rejected — role and scope are independent axes per M10 ADR D3).

### D2 — Admin surfaces STAY `requireRole('admin')`; analytics NOT downgraded to `rag:read`

**Decision:** `/v1/members`, `/v1/api_keys`, `/v1/analytics` keep `requireRole('admin')` with NO scope guard; they are allowlisted in the completeness test.

**Rationale:** they are management/observability surfaces on the ROLE axis. Downgrading analytics to `rag:read` would let any data key read cross-member aggregates — a privilege widening. The member-role-key→403 test locks it.

**Alternatives considered:** double-gate role+scope (rejected — redundant, complicates the allowlist); downgrade analytics to `rag:read` (rejected — forbidden by the DoD; widens access).

### D3 — Completeness via a `SCOPE_GUARD_MARKER` symbol + allowlist, not a heuristic

**Decision:** the guard tags its handler with an exported unique-symbol marker; the completeness test enumerates `app.routes`, and for each CONCRETE `/v1/*` route (no `*`, method ≠ ALL) asserts a marker OR an allowlist entry; wildcard/ALL entries (global middleware) are skipped.

**Rationale:** deterministic + robust to middleware order/count. A request-probe or handler-count heuristic is slow/brittle (false negatives with extra middleware, false positives on wildcard mounts).

**Alternatives considered:** probe every route with a no-scope Principal (rejected — slow); count handlers ≥ 2 (rejected — brittle).

## Dependencies

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale | Why |
|---|---|---|---|---|
| (none) | — | — | Reuses Hono `MiddlewareHandler` + M10 `scopeSatisfies`/`getPrincipal`; `app.routes` is a public Hono field. | Zero new runtime dependency. |

### Existing — use as-is

| Package | Version | Ecosystem | Why |
|---|---|---|---|
| `hono` / `@hono/zod-openapi` | (existing) | npm | middleware + `app.routes` enumeration |

## Dependency Graph

```
Phase 1 (requireScopeOnPrincipal + SCOPE_GUARD_MARKER + unit test) ──┐ (no deps; consumes M10)
        ↓                                                             │
Phase 2 (thread guard into all 9 data register functions) ───────────┤ (needs P1)
        ↓                                                             │
Phase 3 (router-completeness test + scope×verb matrix test) ─────────┤ (needs P1+P2)
        ↓                                                             │
Phase 4 (Integration Validation) ────────────────────────────────────┘ (needs all)
```

## Phase 1 — `requireScopeOnPrincipal` middleware + guard marker

### T1.1 — Add `requireScopeOnPrincipal(required)` + `SCOPE_GUARD_MARKER` (copy theo-memory)

#### Why this step
Every data route needs a single, tested guard; copying the production-validated theo-memory middleware (Rule 9) avoids re-deriving the 403 semantics, and the marker makes completeness mechanically provable. Reasoning: it is the scope-axis twin of `requireRole` in the same file; the marker is an invisible function property (no runtime behavior change) that the completeness test reads.

#### Files to edit
- `packages/api/src/server/middleware/auth.ts`; `packages/api/src/server/middleware/auth.test.ts`.

#### Deep file dependency analysis
Import `scopeSatisfies` from `../auth/scope-hierarchy.js` (M10). Add `export const SCOPE_GUARD_MARKER = Symbol('rag.scopeGuard')`. `requireScopeOnPrincipal(required)` returns a `MiddlewareHandler`; `Object.assign(handler, { [SCOPE_GUARD_MARKER]: required })`. Reads `getPrincipal(c).scopes`. Consumers: Phase 2 register functions + Phase 3 test.

#### TDD
RED: `require_scope_403_when_scope_absent` (asserts 403 + body `{code:'INSUFFICIENT_SCOPE', required, actual}`); `require_scope_passes_when_scope_present`; `require_scope_platform_admin_403_on_data_verb` (least-privilege — `['rag:platform-admin']` → 403 on `rag:read`); `require_scope_handler_carries_marker` (the returned handler has `SCOPE_GUARD_MARKER === required`). GREEN: copy theo-memory + attach marker. REFACTOR: none.

#### Concurrency tests
(none — single-threaded) — a per-request middleware reading an in-memory Principal.

#### Acceptance criteria
- guard returns 403 `INSUFFICIENT_SCOPE {required, actual}` when `scopeSatisfies` is false, else calls `next()`; `guard[SCOPE_GUARD_MARKER] === required`; platform-admin → 403 on a data verb.

#### DoD
`pnpm --filter @usetheo/rag-api test` green for auth middleware; typecheck Done.

## Phase 2 — Thread the guard into all 9 data register functions

### T2.1 — Gate collections, documents, documents-content, elements, chunks per verb

#### Why this step
These are the CRUD data routes; each verb must require its scope so a `rag:read` key cannot mutate and a `rag:write` key cannot delete. Reasoning: inline per-route mount mirrors the existing `requireRole('admin')` usage; the route→verb table (blueprint 4b) is authoritative incl. `PUT /file`→write.

#### Files to edit
- `collections.ts`, `documents.ts`, `documents-content.ts`, `elements.ts`, `chunks.ts`.

#### Deep file dependency analysis
Each `app.<verb>(path, handler)` becomes `app.<verb>(path, requireScopeOnPrincipal('rag:<verb>'), handler)` per the table: GET→read, POST/PATCH/PUT→write (incl. `PUT /v1/documents/:id/file`), DELETE→delete. Import `requireScopeOnPrincipal` in each handler module.

#### TDD
Covered by the Phase 3 scope×verb matrix + completeness tests (behavioral, cross-route). Per-file smoke: existing contract tests still green (the test seam auth verifier grants RAG_DATA_SCOPES, so read+write+delete all pass → no regression).

#### Concurrency tests
(none — single-threaded).

#### Acceptance criteria
- Each data route in collections/documents/documents-content/elements/chunks carries `requireScopeOnPrincipal('rag:<verb>')` per the blueprint table (GET→read, POST/PATCH/PUT→write incl. `PUT /v1/documents/:id/file`, DELETE→delete), verified by `pnpm --filter @usetheo/rag-api test` exiting 0 with zero contract-test regressions.

#### DoD
`pnpm --filter @usetheo/rag-api test` green; typecheck Done.

### T2.2 — Gate retrievals, answers, answers-stream (read semantics) + webhooks (per verb, closes hole)

#### Why this step
retrievals/answers/answers-stream must be `rag:read` (they read the corpus, POST only for the body) so the primary RAG consumer (a read key) works; webhook_endpoints has ZERO authz today — a real hole M11 closes. Reasoning: verb-by-semantics (EEC-1) prevents over-restricting the core path; webhooks get POST/PATCH→write, DELETE→delete, GET→read (EEC-3).

#### Files to edit
- `retrievals.ts`, `answers.ts`, `answers-stream.ts`, `webhooks.ts`.

#### Deep file dependency analysis
`POST /v1/retrievals` / `POST /v1/answers` / `POST /v1/answers/stream` → `requireScopeOnPrincipal('rag:read')`. webhooks: POST/PATCH `/v1/webhook_endpoints`→write, DELETE→delete, GET `/v1/webhook_endpoints(/:id)` + `/v1/webhook_deliveries`→read.

#### TDD
Covered by Phase 3 matrix (incl. the webhook read-key-403-on-POST negative, EEC-3) + completeness.

#### Concurrency tests
(none — single-threaded).

#### Acceptance criteria
- A `rag:read`-scoped key returns HTTP 200 on `POST /v1/retrievals`, `POST /v1/answers`, `POST /v1/answers/stream`, and `GET /v1/webhook_endpoints`, and HTTP 403 `INSUFFICIENT_SCOPE` on `POST`/`DELETE /v1/webhook_endpoints`; all 6 webhook routes carry a scope guard (asserted by the T3.1 completeness test).

#### DoD
`pnpm --filter @usetheo/rag-api test` green; typecheck Done.

## Phase 3 — Completeness + scope×verb tests

### T3.1 — Router-completeness test (marker + allowlist + self-test)

#### Why this step
The DoD makes completeness a build-failing invariant: a future ungated `/v1/*` route must break CI. Reasoning: enumerate `createApp().routes`, marker-detect the guard, allowlist role/exempt; a positive+negative self-test proves the scanner itself works (EEC-4).

#### Files to edit
- `packages/api/tests/contract/router-scope-completeness.test.ts` (NEW).

#### Deep file dependency analysis
Build the app with ALL conditional routes mounted (EC-1 MUST FIX): `createApp({ retriever: makeStubRetriever(), embedder: createStubEmbedder({ dimensions: 1536 }) })` — retrievals/answers/answers-stream register only when `retriever`/`pipeline` are defined (`app.ts:494-509`); pipeline is derived from embedder+retriever. Reuse the stub pattern from `analytics-emit.contract.test.ts:110-111`. Also confirm `registerDocumentsContentRoutes` mounts `PUT /file` under these deps (EC-3). Then `.routes` (`{path, method, handler}[]`): filter concrete data routes (`path.startsWith('/v1/')`, `!path.includes('*')`, `method !== 'ALL'`). Group by (method,path); PASS if any handler has `SCOPE_GUARD_MARKER` OR (method,path) ∈ allowlist (`ROLE_GATED` = members/api_keys/analytics; `EXEMPT` = healthz/openapi.json). FAIL listing ungated routes. Self-test imports the SAME `requireScopeOnPrincipal`/`SCOPE_GUARD_MARKER` the app uses (relative `./auth.js`, EC-2): a probe app with one guarded + one unguarded route → scanner finds/flags correctly.

#### TDD
RED: `every_data_route_has_a_scope_guard_or_allowlist_entry` (FAILS listing any ungated route); `scanner_flags_an_unguarded_probe_route` (negative control); `scanner_detects_a_guarded_probe_route` (positive control). GREEN: Phase 2 guards make the enumeration pass. REFACTOR: extract the scanner helper if reused.

#### Concurrency tests
(none — single-threaded) — static route enumeration.

#### Acceptance criteria
- `router-scope-completeness.test.ts` enumerates `createApp({retriever,embedder}).routes`, exits 0 with all Phase-2 guards present, and FAILS (non-zero) when any guard is removed — proven by the negative-control probe route appearing in the scanner's ungated-routes list.

#### DoD
`pnpm --filter @usetheo/rag-api test` green.

### T3.2 — Scope×verb matrix contract test

#### Why this step
Prove the runtime behavior: each scope allows exactly its verbs; platform-admin is locked out of data; a member-role key is locked out of admin surfaces. Reasoning: this is the observable CWE-441 proof (edge + negative lenses).

#### Files to edit
- `packages/api/tests/contract/per-verb-scope.contract.test.ts` (NEW).

#### Deep file dependency analysis
Build the app with injected `retriever`+`embedder` stubs (EC-1) so retrievals/answers are testable. A stub `AuthVerifier` maps test keys → Principals with specific `scopes`/`role` (mirror `api-keys.contract.test.ts` + `analytics-emit.contract.test.ts` deps). Exercise representative routes across verbs.

#### TDD
RED (matrix): `read_key_200_on_get_403_on_post_and_delete`; `read_key_200_on_post_retrievals_and_answers` (EC-1 verb-by-semantics); `write_key_200_on_write_403_on_delete`; `delete_key_200_on_delete`; `platform_admin_key_403_on_every_data_verb` (read/write/delete representative routes); `member_role_key_403_on_members_and_api_keys_and_analytics`; `read_key_403_on_post_webhook_endpoints_200_on_get` (EEC-3). GREEN: Phase 2 guards. REFACTOR: none.

#### Concurrency tests
(none — single-threaded).

#### Acceptance criteria
- all matrix cases pass; platform-admin 403 on every data verb; member-role 403 on all 3 admin surfaces; webhook read-key negative holds.

#### DoD
`pnpm --filter @usetheo/rag-api test` green.

## Phase 4 — Integration Validation

### T4.1 — Full-chain gates

#### Why this step
"Eat your own cooking": prove all guards compile, the completeness test passes, no existing contract/integration test regressed (the test-seam verifier grants RAG_DATA_SCOPES so legacy suites still 200). Reasoning: a per-route middleware addition can accidentally 403 a legitimate path — the full suite + matrix catch it.

#### Files to edit
- (none new) — runs `pnpm -r test`/`typecheck`/`lint`.

#### Failure-scenarios chaos pass
(none — no external I/O touched) — M11 is pure in-process middleware reading an already-resolved Principal; no new network/DB/queue surface. The guard's only failure mode is a deterministic 403, covered by the matrix.

#### Concurrency tests
(none — single-threaded).

#### Acceptance criteria
- `pnpm -r test` + `typecheck` + `lint` green; `/deps-audit` PASS (0 new dep); CHANGELOG updated; `run_validation.py` exit 0; `/code-quality` ∉ {FAIL_HARD, INVALID}.

#### DoD
Full chain green; CHANGELOG `[Unreleased]` has the M11 entry.

## Coverage Matrix

| DoD item (ROADMAP M11) | Task(s) |
|---|---|
| `requireScopeOnPrincipal(required)` middleware (403 INSUFFICIENT_SCOPE) | T1.1 |
| ALL data registrations gated per verb (incl. documents-content PUT /file→write, answers-stream→read, webhook_endpoints per verb) | T2.1, T2.2 |
| Guard-composition rule: admin surfaces stay requireRole('admin'), analytics NOT downgraded; member-key never satisfies admin | D2, T3.2 |
| Router-completeness test (enumerate app.routes, FAIL on ungated) | T3.1 |
| Scope×verb matrix test (read/write/delete/platform-admin/member) | T3.2 |
| `pnpm -r test`/typecheck/lint green; CHANGELOG; `/review` READY_TO_MERGE | T4.1 |

**Coverage: 6/6 DoD items mapped (100%).**

## Failure scenarios

(none — no external I/O touched.) M11 adds pure in-process Hono middleware that reads the Principal
already resolved by `bearerAuth`. No new external dependency (HTTP client / DB / queue / RPC). The guard's
only outcome is a deterministic 200 (next) or 403 (INSUFFICIENT_SCOPE), both covered by the matrix.

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| A later route added ungated → silent authz hole | HIGH | the router-completeness test (T3.1) enumerates `app.routes` and FAILS the build on any ungated concrete `/v1/*` | paulohenriquevn |
| Analytics silently downgraded to a data scope → cross-member read leak | HIGH | D2 keeps it on `requireRole('admin')` + T3.2 asserts a member-role key gets 403 on all 3 admin surfaces | paulohenriquevn |
| Over-restricting the core read path (retrievals/answers as write) | MEDIUM | verb-by-semantics (EEC-1): these map to `rag:read`; T3.2 asserts a read key → 200 | paulohenriquevn |
| Completeness scanner false-positive on global `/v1/*` middleware | MEDIUM | EEC-2: skip wildcard/`ALL` entries; positive+negative self-test (T3.1) proves the scanner | paulohenriquevn |

## Unresolved Questions

(none — every decision is resolved at plan time: the guard shape (D1), the admin-surface composition
(D2), and the completeness technique (D3) are locked by the blueprint; the route→verb table is fully
enumerated. The only deferred item — the mint surface — is M12, not an open question.)

## Global Definition of Done

Per `.claude/rules/testing.md` + `.claude/rules/architecture.md` + ROADMAP M11 DoD: all 6 Coverage-Matrix
items delivered; `pnpm -r test`/`typecheck`/`lint` green; `/deps-audit` PASS (0 new dep); CHANGELOG
updated; the completeness + scope×verb matrix tests green; `/code-quality` ∉ {FAIL_HARD, INVALID};
`/review` = READY_TO_MERGE. File-size budget 500 LoC per file.

## Final Phase: Integration Validation

T4.1 is the integration gate — the plan is NOT complete until `pnpm -r test`/`typecheck`/`lint` pass and
the completeness test green-lights every `/v1/*` route. A newly-ungated route means a construction site
was missed; the completeness test is exactly what catches it.
