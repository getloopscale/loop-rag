---
slug: r4-api-openapi-public
created_at: 2026-06-20
goal: Register every remaining v1 route in /v1/openapi.json via createRoute so the public OpenAPI spec is complete, with zero runtime/status-code regression.
---

# Plan: Complete the public OpenAPI spec (`r4-api-openapi-public`)

> **Version 1.0** — The OpenAPI 3.1 document at `GET /v1/openapi.json` currently lists only 3 routes (healthz + 2 chunks); the 33 routes across 8 domain handlers (collections, documents, documents-content, retrievals, answers, webhooks, api_keys, members) are absent because those handlers use plain `app.get/post/...`. The slice registers each missing route with the OpenAPI registry via `createRoute(...)` + `app.openAPIRegistry.registerPath(...)` (the exact idiom `chunks.ts` already proves), and registers a `bearerAuth` security scheme. Handlers stay as plain `app.get/post` — see ADR D1. Net: a complete, accurate public API contract with no behavior change.

## Goal

> Enable API consumers and codegen tools to see every `/v1` route in `GET /v1/openapi.json` so the public OpenAPI contract is complete, measured by the `openapi.contract.test.ts` `it.each` asserting all 36 v1 routes (3 existing + 33 new) are present AND the bearerAuth security scheme is documented AND `pnpm --filter @usetheo/rag-api test` stays green (no status-code regression).

## Context

`r4-api-openapi-public` shipped its infrastructure in rc.18 (`GET /v1/openapi.json` via `app.doc(...)` at `packages/api/src/server/app.ts:259`) but only migrated healthz + chunks. The architecture-audit roadmap sync (rc.28) flagged the remaining 8 handlers as the highest-value gap for public exposure: the published spec under-documents the API, so codegen/clients cannot discover collections/documents/retrievals/answers/webhooks/api_keys/members.

The r4-api-openapi-public discovery blueprint (`knowledge-base/discoveries/blueprints/r4-api-openapi-public-blueprint.md`, 4 coverage corners + 2 ADRs) establishes the decisive constraint: on the installed `@hono/zod-openapi@0.18.4`, `app.openapi(route, handler)` does NOT runtime-validate responses, but DOES mount request validators returning HTTP 400 — which would collide with the 74 existing contract assertions on HTTP 422 (bespoke per-handler error envelopes). The register-only pattern (`registerPath`) populates the spec identically without mounting validators, so it carries zero rework and zero status-code regression.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/server/app.ts` | 331 | `c9daaee` (2026-06-19) | composition root; `app.doc('/v1/openapi.json')` at l.259; wires all `registerXRoutes` | Same boot order + auth-exempt order (openapi.json before bearerAuth); add `registerComponent('securitySchemes', 'bearerAuth')` only |
| `packages/api/src/server/handlers/collections.ts` | 149 | `eb17ce0` (2026-06-20) | 5 routes (POST/GET list/GET id/PATCH/DELETE) | Same `registerCollectionsRoutes` signature + plain `app.get/post` handlers + status codes unchanged |
| `packages/api/src/server/handlers/documents.ts` | 681 | `6bde6c4` (2026-06-19) | 10 routes (raw/url/list/get/patch/delete/retry/multipart/put-raw/put-url) | Same handlers + status codes unchanged |
| `packages/api/src/server/handlers/documents-content.ts` | 149 | `6bde6c4` (2026-06-19) | 3 routes (content/summary/file) | Same handlers + status codes unchanged |
| `packages/api/src/server/handlers/retrievals.ts` | 202 | `6bde6c4` (2026-06-19) | 1 route (POST /v1/retrievals) | Same handler + status codes unchanged |
| `packages/api/src/server/handlers/answers.ts` | 108 | `6bde6c4` (2026-06-19) | 1 route (POST /v1/answers) | Same handler + status codes unchanged |
| `packages/api/src/server/handlers/webhooks.ts` | 99 | `6bde6c4` (2026-06-19) | 6 routes (endpoints CRUD + deliveries) | Same handlers + status codes unchanged |
| `packages/api/src/server/handlers/api-keys.ts` | 86 | `6bde6c4` (2026-06-19) | 3 routes (POST/GET/DELETE) | Same handlers + role gate unchanged |
| `packages/api/src/server/handlers/members.ts` | 80 | `6bde6c4` (2026-06-19) | 4 routes (GET/POST/PATCH/DELETE) | Same handlers + role gate unchanged |
| `packages/api/tests/contract/openapi.contract.test.ts` | 61 | `43dc6f4` (2026-06-20) | spec contract tests (currently asserts ≥3 routes) | Existing assertions stay valid; extend with the 36-route `it.each` + security assertions |

### Current callers / dependents

- **`/v1/openapi.json`**: generated lazily by `app.doc(...)` from the OpenAPI registry; consumed by codegen/clients + `openapi.contract.test.ts`. External: the spec is a public artifact (consumers read it).
- **`registerXRoutes(app, ...)`** functions: called once each in `createApp` (`app.ts:283-323`). Each gains `registerPath` calls; signatures unchanged.
- **`app.openAPIRegistry`**: the registry exposed on `OpenAPIHono` (`@hono/zod-openapi@0.18.4`); `chunks.ts:89-90` already calls `registerPath` on it.

### Domain glossary

- **createRoute** — `@hono/zod-openapi` factory describing a route (method/path/request/responses/security/tags) for the OpenAPI registry.
- **register-only (Pattern A)** — `app.openAPIRegistry.registerPath(createRoute(...))` populates the spec WITHOUT mounting a request validator; the handler stays plain `app.get/post`.
- **{param} vs :param** — `createRoute.path` uses the OpenAPI `{param}` form; the live Hono handler uses `:param`. Both forms coexist; the handler path is NOT changed.
- **bearerAuth** — the workspace API key sent as `Authorization: Bearer <token>`; documented as an OpenAPI `http`/`bearer` security scheme.

### Architecture boundaries affected

Per `rules/architecture.md`: interface layer only (handlers + composition root). No domain/infrastructure change, no dependency-direction change. The slice adds OpenAPI metadata + a security-scheme registration; it crosses no layer boundary.

## Prior Art & Related Work

- **Internal blueprint**: `knowledge-base/discoveries/blueprints/r4-api-openapi-public-blueprint.md` — ADR D1 (Pattern A vs B, with the no-runtime-response-validation finding), ADR D2 (security registration), the 33-route inventory, the all-routes test design.
- **In-repo exemplars**: `packages/api/src/server/handlers/chunks.ts:36-90` (Pattern A: createRoute + `registerPath` + plain `app.get`), `packages/api/src/server/handlers/healthz.ts:13-27` (Pattern B full `app.openapi`).
- **Installed lib**: `@hono/zod-openapi@0.18.4` — `app.openAPIRegistry` (`dist/index.d.ts:138`); no-runtime-response-validation evidence (`dist/index.js:73-148`); request-validator default 400 (`@hono/zod-validator/dist/index.js:29-30`).
- **Reusable contract schemas**: `@usetheo/rag/contract/*` (single zod 3.25.76 in the tree → safe to reuse as response schemas; blueprint Corner 2).

## Dependencies

No new runtime or dev dependencies. Uses `@hono/zod-openapi@^0.18` (already a dep of `@usetheo/rag-api`) and the existing `@usetheo/rag/contract/*` Zod schemas.

| Dependency | Version (pinned) | New? | Rationale |
|---|---|---|---|
| `@hono/zod-openapi` | `^0.18.0` | no | `createRoute` + `app.openAPIRegistry.registerPath/registerComponent` already used by chunks.ts/healthz.ts |
| (none added) | — | no | Spec metadata + security scheme only |

## Objective

- [ ] All 33 domain routes registered in `/v1/openapi.json` via `createRoute` + `registerPath` (collections 5, documents 10, documents-content 3, retrievals 1, answers 1, webhooks 6, api_keys 3, members 4).
- [ ] `bearerAuth` security scheme registered in `createApp`; protected routes tagged `security: [{ bearerAuth: [] }]`; healthz/openapi.json untagged.
- [ ] `openapi.contract.test.ts` asserts all 36 v1 routes present + the security scheme + that healthz has no security.
- [ ] No status-code regression: the 74 existing 422 assertions + full contract/unit suite stay green.
- [ ] Handlers' runtime behavior unchanged (plain `app.get/post` retained; paths unchanged).

## ADRs

### D1 — Use register-only (Pattern A: `createRoute` + `registerPath`), NOT full `app.openapi(route, handler)`

- Decision: register each route's `createRoute(...)` definition with `app.openAPIRegistry.registerPath(...)` and keep the existing plain `app.get/post` handlers, exactly as `chunks.ts` does.
- Rationale: on `@hono/zod-openapi@0.18.4`, `app.openapi` does NOT runtime-validate responses (blueprint: `dist/index.js:73-148`) — so Pattern B buys zero runtime correctness — but it DOES mount request validators that return HTTP 400 (`@hono/zod-validator/dist/index.js:29-30`), colliding with the 74 existing contract assertions on HTTP 422 + 33 bespoke per-handler error envelopes. Pattern A populates the spec identically with zero rework and zero status-code regression, directly honoring the slice's "no rework" constraint and its "complete public spec" value.
- Alternatives considered: (a) **Pattern B full `app.openapi`** — rejected: breaks 74 tests (400 vs 422) and forces reconciling 33 error shapes through a global `defaultHook` for no runtime benefit; (b) **Pattern B with request-less routes** (omit request schemas to avoid the 400) — rejected: yields a poorer spec (no documented params) than registerPath, which documents params without validating.
- Consequences: the spec documents request shapes + responses as DOCUMENTATION (responses are not runtime-validated anyway). Response schemas reuse `@usetheo/rag/contract/*` or be inline `z.object().passthrough()` — fidelity is cosmetic. Handlers and their 422 behavior are untouched.

### D2 — Register a single `bearerAuth` HTTP-bearer security scheme; tag protected routes

- Decision: call `app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer', ... })` inside `createApp` next to `app.doc(...)`; set `security: [{ bearerAuth: [] }]` on every `/v1/*` route except healthz + openapi.json (auth-exempt).
- Rationale: `/v1/*` is auth-enforced (`app.ts:277` bearerAuth middleware) but the spec declares no security, so the published contract under-documents auth. One scheme + per-route tags makes the contract honest for codegen/clients.
- Alternatives considered: (a) global `security` at the document root — rejected: would wrongly tag the auth-exempt healthz/openapi.json; per-route tagging is precise; (b) omit security from the spec — rejected: under-documents the real auth requirement.
- Consequences: consumers see auth requirements per route; the all-routes test asserts the scheme is present and that healthz stays untagged.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| `{param}` vs `:param` path-form duality — a wrong form puts a route under the wrong spec path | Medium | Copy the chunks.ts idiom verbatim; the `it.each` all-routes test asserts each `{param}` path key is present | implementer |
| Response schema inaccurate (cosmetic, since responses are not runtime-validated) | Low | Reuse `@usetheo/rag/contract/*` schemas where they exist; `.passthrough()` inline otherwise; documentation-only | implementer |
| Security-tag drift — a route omits the `security` tag | Low | The all-routes test asserts representative protected routes declare `security` and healthz does not | implementer |
| Large mechanical diff (8 files, 33 createRoute defs) risks a typo in a path/method | Medium | The `it.each` over the full 36-route list (method+path) is the safety net; typecheck + full suite gate | implementer |
| `registerComponent` must run before the first `/v1/openapi.json` request | Low | Placed inside `createApp` next to `app.doc(...)`; doc generated lazily per request | implementer |

## Unresolved Questions

- Q1 — Does every protected route reuse the exact `@usetheo/rag/contract/*` response schema, or is inline `z.object().passthrough()` acceptable? Resolved at plan time: reuse contract schemas where they exist (retrieval, answer, webhook, collection, document); inline `.passthrough()` for repository DTOs without a published contract schema. Responses are not runtime-validated (D1), so fidelity is documentation-only. `/edge-case-plan` reviews this.
- Q2 — Does tagging `security` on routes change the auth-exempt behavior of healthz/openapi.json? Resolved: no — `security` in the spec is documentation; runtime auth is the `bearerAuth` middleware, which already exempts healthz/openapi.json (`app.ts:257-277`). The test asserts both the doc tag and the runtime exemption.
- Q3 — `(none beyond Q1/Q2 — every routing decision is in the 33-route inventory)`.

## Dependency Graph

```
P0 (security scheme in createApp) ──▶ P1 collections ──▶ P2 documents(+content) ──▶ P3 retrievals+answers ──▶ P4 webhooks ──▶ P5 api-keys+members ──▶ P6 all-routes test + gate
```

P1–P5 are independent of each other (each touches a different handler) and run in any order; P0 must land first (the security scheme they tag must be registered), and P6 last (asserts the cumulative result).

---

## Phase 0: Security scheme

### T0.1 — Register `bearerAuth` security scheme in `createApp`

#### Objective
Register the `bearerAuth` HTTP-bearer security scheme so per-route `security` tags resolve in the spec.

#### Why this step (action + reasoning)
1. **What this step does** — adds `app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {...})` next to `app.doc(...)` in `createApp`.
2. **Why it is necessary now** — every protected route in P1–P5 tags `security: [{ bearerAuth: [] }]`; the scheme must exist in the registry first or the tag references an undefined component (D2).

#### Evidence
`app.ts:259` `app.doc('/v1/openapi.json', ...)`; `app.ts:277` bearerAuth middleware; blueprint D2.

#### Files to edit
```
packages/api/src/server/app.ts — registerComponent('securitySchemes','bearerAuth',{type:'http',scheme:'bearer'}) near app.doc
```

#### Deep file dependency analysis
`createApp` (Baseline row): add one `registerComponent` call before `app.doc` returns the lazily-generated spec. No route wiring change. Downstream: every P1–P5 route's `security` tag resolves.

#### Tasks
1. Add the `registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer', description: '...' })` call inside `createApp`.

#### TDD
```
RED:     openapi spec components.securitySchemes.bearerAuth absent → new test asserts present (fails)
GREEN:   registerComponent added → spec documents the scheme
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api test -t openapi
```

#### Concurrency tests
(none — single-threaded) spec registration runs once at app construction; no concurrent code path.

#### Acceptance Criteria
- [ ] `/v1/openapi.json` `components.securitySchemes.bearerAuth` = `{ type: 'http', scheme: 'bearer' }` — asserted by `pnpm --filter @usetheo/rag-api test -t openapi`.
- [ ] Existing openapi tests still green — `pnpm --filter @usetheo/rag-api test -t openapi` exits 0.

#### DoD (Definition of Done)
- [ ] Scheme registered; openapi tests green; typecheck clean.

---

## Phase 1: collections (5 routes)

### T1.1 — Register collections routes in the OpenAPI spec

#### Objective
Add `createRoute` defs for the 5 collections routes + `registerPath` each; tag protected.

#### Why this step (action + reasoning)
1. **What this step does** — defines `createRoute` for POST `/v1/collections`, GET `/v1/collections`, GET `/v1/collections/{id}`, PATCH `/v1/collections/{id}`, DELETE `/v1/collections/{id}`; calls `app.openAPIRegistry.registerPath(...)` for each; keeps the existing `app.post/get/patch/delete` handlers unchanged.
2. **Why it is necessary now** — collections is the first domain absent from the spec; establishes the per-handler idiom the remaining phases copy.

#### Evidence
Blueprint inventory rows 1–5 (`collections.ts:100,112,121,128,142`); chunks.ts:89-90 idiom.

#### Files to edit
```
packages/api/src/server/handlers/collections.ts — add 5 createRoute + registerPath; handlers unchanged
```

#### Deep file dependency analysis
`collections.ts` (Baseline): add `import { createRoute, z } from '@hono/zod-openapi'` + 5 route defs + 5 `registerPath` calls at the top of `registerCollectionsRoutes`. The plain handlers below are unchanged (paths use `:id`). Downstream: spec gains 5 collection paths.

#### Deep Dives
- Invariant: handler status codes (201/200/404/422/204) unchanged — registerPath mounts no validator (D1).
- Edge case: PATCH + POST declare `request.body` for docs only (no validator under Pattern A).
- Path form: `/v1/collections/{id}` in createRoute; `:id` in `app.get`.

#### Tasks
1. Add the 5 `createRoute` defs (method/path/request/responses/security/tags).
2. Add 5 `registerPath` calls.

#### TDD
```
RED:     it.each (P6) asserts /v1/collections + /v1/collections/{id} present → fails before registerPath
GREEN:   registerPath added → routes appear in spec
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api typecheck && pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests
(none — single-threaded) route registration only; no concurrent code path added.

#### Acceptance Criteria
- [ ] `/v1/collections` (POST+GET) and `/v1/collections/{id}` (GET+PATCH+DELETE) present in `/v1/openapi.json` — asserted by the P6 `it.each`.
- [ ] Collections contract tests unchanged + green — `pnpm --filter @usetheo/rag-api test -t collections` exits 0.
- [ ] Pass: size — `collections.ts` ≤ 500 lines.

#### DoD (Definition of Done)
- [ ] 5 routes registered; typecheck + collections tests green; handler behavior unchanged.

---

## Phase 2: documents + documents-content (13 routes)

### T2.1 — Register documents routes (10)

#### Objective
`createRoute` + `registerPath` for the 10 documents routes.

#### Why this step (action + reasoning)
1. **What this step does** — registers raw/url/list/get/patch/delete/retry/multipart/put-raw/put-url (inventory rows 6–15).
2. **Why it is necessary now** — documents is the largest domain absent from the spec.

#### Evidence
Blueprint inventory rows 6–15 (`documents.ts:332,408,468,481,488,502,536,565,584,629`).

#### Files to edit
```
packages/api/src/server/handlers/documents.ts — add 10 createRoute + registerPath; handlers unchanged
```

#### Deep file dependency analysis
`documents.ts` (Baseline, 681 LoC): add createRoute defs + registerPath at the top of `registerDocumentsRoutes`. Handlers unchanged. Note: multipart (row 13) + PUT raw/url (14/15) documented with `requestBody` for docs only.

#### Deep Dives
- Invariant: all status codes (202/200/404/413/422/503/204) unchanged.
- Edge case: the file is already 681 LoC; createRoute defs push it higher — acceptable for a handler-with-route-defs file, but keep route defs terse; if it approaches the budget materially, the route defs move to a co-located `documents.routes.ts` (note in DoD).

#### Tasks
1. Add 10 `createRoute` defs + 10 `registerPath` calls.

#### TDD
```
RED:     P6 it.each asserts the 10 documents paths → fails before registerPath
GREEN:   registerPath added
REFACTOR: extract route defs to documents.routes.ts only if documents.ts exceeds the size budget
VERIFY:  pnpm --filter @usetheo/rag-api typecheck && pnpm --filter @usetheo/rag-api test -t documents
```

#### Concurrency tests
(none — single-threaded) route registration only.

#### Acceptance Criteria
- [ ] All 10 documents paths present in spec — asserted by the P6 `it.each`.
- [ ] documents contract tests green — `pnpm --filter @usetheo/rag-api test -t documents` exits 0.
- [ ] Pass: size — `documents.ts` (or extracted `documents.routes.ts`) ≤ 500 lines per file.

#### DoD (Definition of Done)
- [ ] 10 routes registered; typecheck + documents tests green.

### T2.2 — Register documents-content routes (3)

#### Objective
`createRoute` + `registerPath` for content/summary/file (inventory rows 16–18).

#### Why this step (action + reasoning)
1. **What this step does** — registers GET `/v1/documents/{id}/content`, GET `/v1/documents/{id}/summary`, PUT `/v1/documents/{id}/file`.
2. **Why it is necessary now** — completes the documents domain in the spec.

#### Evidence
Blueprint inventory rows 16–18 (`documents-content.ts:33,49,93`).

#### Files to edit
```
packages/api/src/server/handlers/documents-content.ts — add 3 createRoute + registerPath; handlers unchanged
```

#### Deep file dependency analysis
`documents-content.ts` (Baseline): add 3 route defs + registerPath; handlers unchanged.

#### Tasks
1. Add 3 `createRoute` defs + 3 `registerPath` calls.

#### TDD
```
RED:     P6 it.each asserts the 3 content paths → fails before registerPath
GREEN:   registerPath added
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api typecheck && pnpm --filter @usetheo/rag-api test -t documents
```

#### Concurrency tests
(none — single-threaded) route registration only.

#### Acceptance Criteria
- [ ] 3 content/summary/file paths present in spec — asserted by the P6 `it.each`.
- [ ] documents-content contract tests green — `pnpm --filter @usetheo/rag-api test -t documents` exits 0.

#### DoD (Definition of Done)
- [ ] 3 routes registered; typecheck + tests green.

---

## Phase 3: retrievals + answers (2 routes)

### T3.1 — Register retrievals (1) + answers (1)

#### Objective
`createRoute` + `registerPath` for POST `/v1/retrievals` and POST `/v1/answers`, reusing `@usetheo/rag/contract` response schemas.

#### Why this step (action + reasoning)
1. **What this step does** — registers the two RAG endpoints, reusing `RetrievalResponseSchema` + `AnswerSchema` from the contract for response fidelity.
2. **Why it is necessary now** — the RAG endpoints are the headline of the API; their spec entries are high-value.

#### Evidence
Blueprint inventory rows 19–20 (`retrievals.ts:129`, `answers.ts:61`); contract schemas in `@usetheo/rag/contract/retrieval` + `@usetheo/rag/contract/answer`.

#### Files to edit
```
packages/api/src/server/handlers/retrievals.ts — add createRoute + registerPath; handler unchanged
packages/api/src/server/handlers/answers.ts — add createRoute + registerPath; handler unchanged
```

#### Deep file dependency analysis
Both: add 1 route def + registerPath each; reuse contract Zod schemas as response `schema`. Handlers unchanged (status codes 200/400/404/422/501/503).

#### Tasks
1. retrievals.ts: createRoute (POST /v1/retrievals) + registerPath.
2. answers.ts: createRoute (POST /v1/answers) + registerPath.

#### TDD
```
RED:     P6 it.each asserts /v1/retrievals + /v1/answers → fails before registerPath
GREEN:   registerPath added
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api typecheck && pnpm --filter @usetheo/rag-api test -t "retrieval|answer"
```

#### Concurrency tests
(none — single-threaded) route registration only.

#### Acceptance Criteria
- [ ] `/v1/retrievals` + `/v1/answers` present in spec — asserted by the P6 `it.each`.
- [ ] retrievals + answers contract tests green — `pnpm --filter @usetheo/rag-api test -t "retrieval|answer"` exits 0.

#### DoD (Definition of Done)
- [ ] 2 routes registered; typecheck + tests green.

---

## Phase 4: webhooks (6 routes)

### T4.1 — Register webhooks routes

#### Objective
`createRoute` + `registerPath` for the 6 webhook routes (endpoints CRUD + deliveries audit).

#### Why this step (action + reasoning)
1. **What this step does** — registers POST/GET-list/GET-id/PATCH/DELETE `/v1/webhook_endpoints` + GET `/v1/webhook_deliveries` (inventory rows 21–26).
2. **Why it is necessary now** — completes the webhook domain in the spec.

#### Evidence
Blueprint inventory rows 21–26 (`webhooks.ts:40,53,60,67,82,90`); reuse `@usetheo/rag/contract/webhook` schemas.

#### Files to edit
```
packages/api/src/server/handlers/webhooks.ts — add 6 createRoute + registerPath; handlers unchanged
```

#### Deep file dependency analysis
`webhooks.ts` (Baseline): add 6 route defs + registerPath; handlers unchanged. The create response documents the one-time `secret` field.

#### Tasks
1. Add 6 `createRoute` defs + 6 `registerPath` calls.

#### TDD
```
RED:     P6 it.each asserts the 6 webhook paths → fails before registerPath
GREEN:   registerPath added
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api typecheck && pnpm --filter @usetheo/rag-api test -t webhook
```

#### Concurrency tests
(none — single-threaded) route registration only.

#### Acceptance Criteria
- [ ] `/v1/webhook_endpoints` (+`/{id}`) and `/v1/webhook_deliveries` present in spec — asserted by the P6 `it.each`.
- [ ] webhooks contract tests green — `pnpm --filter @usetheo/rag-api test -t webhook` exits 0.

#### DoD (Definition of Done)
- [ ] 6 routes registered; typecheck + tests green.

---

## Phase 5: api-keys + members (7 routes)

### T5.1 — Register api-keys (3) + members (4)

#### Objective
`createRoute` + `registerPath` for the role-gated workspace-management routes.

#### Why this step (action + reasoning)
1. **What this step does** — registers POST/GET/DELETE `/v1/api_keys` + GET/POST/PATCH/DELETE `/v1/members` (inventory rows 27–33).
2. **Why it is necessary now** — completes the multi-tenancy management surface in the spec.

#### Evidence
Blueprint inventory rows 27–33 (`api-keys.ts:30,75,80`, `members.ts:34,39,56,71`).

#### Files to edit
```
packages/api/src/server/handlers/api-keys.ts — add 3 createRoute + registerPath; handlers unchanged
packages/api/src/server/handlers/members.ts — add 4 createRoute + registerPath; handlers unchanged
```

#### Deep file dependency analysis
Both: add route defs + registerPath; handlers + role gate unchanged. The api_keys create response documents the one-time `token` field.

#### Tasks
1. api-keys.ts: 3 createRoute + registerPath.
2. members.ts: 4 createRoute + registerPath.

#### TDD
```
RED:     P6 it.each asserts /v1/api_keys(+/{id}) + /v1/members(+/{user_id}) → fails before registerPath
GREEN:   registerPath added
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-api typecheck && pnpm --filter @usetheo/rag-api test -t "api.keys|member"
```

#### Concurrency tests
(none — single-threaded) route registration only.

#### Acceptance Criteria
- [ ] All 7 api_keys + members paths present in spec — asserted by the P6 `it.each`.
- [ ] api-keys + members contract tests green — `pnpm --filter @usetheo/rag-api test -t "api.keys|member"` exits 0.

#### DoD (Definition of Done)
- [ ] 7 routes registered; typecheck + tests green.

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | bearerAuth security scheme documented | T0.1 | registerComponent in createApp |
| 2 | collections 5 routes in spec | T1.1 | createRoute + registerPath |
| 3 | documents 10 routes in spec | T2.1 | createRoute + registerPath |
| 4 | documents-content 3 routes in spec | T2.2 | createRoute + registerPath |
| 5 | retrievals 1 route in spec | T3.1 | createRoute + registerPath (reuse contract schema) |
| 6 | answers 1 route in spec | T3.1 | createRoute + registerPath (reuse contract schema) |
| 7 | webhooks 6 routes in spec | T4.1 | createRoute + registerPath |
| 8 | api_keys 3 routes in spec | T5.1 | createRoute + registerPath |
| 9 | members 4 routes in spec | T5.1 | createRoute + registerPath |
| 10 | all 36 v1 routes asserted present + security asserted | T6.1 | openapi.contract.test it.each + security tests |
| 11 | no status-code regression (74 × 422) | T6.1 + Final | full contract suite green |
| 12 | register-only pattern (no app.openapi rework) | T1.1, T2.1, T2.2, T3.1, T4.1, T5.1 (per D1) | registerPath; handlers unchanged |

**Coverage: 12/12 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed.
- [ ] All tests passing — `pnpm --filter @usetheo/rag-api test` green (contract + unit; 422 assertions intact).
- [ ] Zero type errors — `pnpm -r typecheck`.
- [ ] Zero lint errors — `pnpm --filter @usetheo/rag-api lint` (src + tests).
- [ ] File-size budget respected (per `rules/architecture.md`) — touched handler files ≤ 500 lines (documents.ts route defs extracted to `documents.routes.ts` if needed).
- [ ] CHANGELOG.md updated under `[Unreleased] § Added` (OpenAPI spec now documents all v1 routes + bearerAuth).
- [ ] Backward compatibility preserved — no handler path/status-code change; `/v1/openapi.json` only gains entries.
- [ ] Plan-specific criteria:
  - [ ] `/v1/openapi.json` lists ≥ 36 v1 paths — `node -e` count via `createApp({}).request('/v1/openapi.json')` ≥ 36.
  - [ ] `components.securitySchemes.bearerAuth` documented; `/v1/healthz` has no `security`.
  - [ ] The 8 handler `registerXRoutes` signatures unchanged (grep diff shows only added createRoute/registerPath + imports).
- [ ] **Runtime-metric proof** — n/a (no new counters; documentation-only).
- [ ] **Plan archived** — after `/review` READY_TO_MERGE + merge, move plan to `knowledge-base/plans/completed/`.

## Failure scenarios

```
(none — no external I/O touched)
```

Rationale: the slice adds OpenAPI registry metadata + a security-scheme component consumed by the lazily-generated `/v1/openapi.json` document. No handler I/O path (pg, queue, HTTP) is added or modified; the spec is generated in-process from the registry. Resilience of the existing endpoints is unchanged and covered by their existing tests.

## Final Phase: Integration Validation (MANDATORY)

> Runs after P0–P5. The plan is not done until the chain passes.

### T6.1 — All-routes-present contract test + gate

#### Objective
Extend `openapi.contract.test.ts` with an `it.each` over all 36 v1 routes (3 existing + 33 new) asserting each is present in `/v1/openapi.json`, plus security-scheme assertions; run the full validation chain.

#### Files to edit
```
packages/api/tests/contract/openapi.contract.test.ts — it.each(36 routes) present + bearerAuth scheme + healthz untagged
```

#### Tasks
1. Add the 36-route `it.each` (method + `{param}` path) asserting `spec.paths[path][method]` defined.
2. Add: `components.securitySchemes.bearerAuth` present; a representative protected route declares `security`; `/v1/healthz` has none.
3. Run the full chain (VERIFY).
4. Update CHANGELOG `[Unreleased] § Added`.

#### TDD
```
RED:     it.each over 36 routes → fails for any route not yet registered
GREEN:   all phases registered → every route present; security asserted
REFACTOR: None expected
VERIFY:  pnpm -r typecheck && pnpm --filter @usetheo/rag-api lint && pnpm --filter @usetheo/rag-api test
```

#### Concurrency tests
(none — single-threaded) assertion-only test against the in-process spec.

#### Acceptance Criteria
- [ ] `it.each` asserts all 36 v1 routes present — `pnpm --filter @usetheo/rag-api test -t openapi` exits 0.
- [ ] bearerAuth scheme asserted present; healthz untagged — `pnpm --filter @usetheo/rag-api test -t openapi` exits 0.
- [ ] Full contract+unit suite green (74 × 422 intact) — `pnpm --filter @usetheo/rag-api test` exits 0.
- [ ] `pnpm -r typecheck` + `pnpm --filter @usetheo/rag-api lint` clean.

### Execution

```
pnpm -r typecheck
pnpm --filter @usetheo/rag-api lint
pnpm --filter @usetheo/rag-api test
# spec route count (>= 36):
node --import tsx -e "import('./packages/api/src/server/app.ts').then(async m=>{const s=await (await m.createApp({}).request('/v1/openapi.json')).json();console.log('paths:',Object.keys(s.paths).length)})"
```

### Acceptance Criteria

- [ ] All test suites green (contract + unit) — `pnpm --filter @usetheo/rag-api test` exits 0.
- [ ] Zero type errors and zero lint errors — `pnpm -r typecheck && pnpm --filter @usetheo/rag-api lint` exit 0.
- [ ] `/v1/openapi.json` path count ≥ 36.
- [ ] Runtime-metric proof — n/a; 0 new counters (`grep -c 'new Counter' diff` = 0).
- [ ] Failure scenarios — `## Failure scenarios` literally declares `(none — no external I/O touched)`.

### If Validation Fails

1. Identify plan-caused vs pre-existing failures.
2. Fix all plan-caused failures (almost always a `{param}` path-form typo or a missing registerPath).
3. Re-run the chain.
4. Pre-existing issues logged in the PR description, not blockers.
