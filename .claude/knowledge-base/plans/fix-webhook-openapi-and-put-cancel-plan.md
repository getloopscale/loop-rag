---
slug: fix-webhook-openapi-and-put-cancel
created_at: 2026-07-03
issues: [69, 70]
goal: Eliminate the webhook-endpoints OpenAPI/runtime schema drift (#69) by deriving the route schemas from the core Zod source-of-truth, and fix the PUT /:id/url cancel-before-fetch ordering (#70) so a failing fetch never cancels the in-flight job — verified by a drift-guard contract test asserting the generated /v1/openapi.json request schema requires `name` (not `events`) and a handler test asserting a 502 leaves the active job un-cancelled.
---

# Plan: fix-webhook-openapi-and-put-cancel (#69 + #70)

## Goal

Two self-contained bug fixes found in the live REST journey sweep: (1) #69 — the `POST`/`PATCH /v1/webhook_endpoints` OpenAPI request schemas and the endpoint response schema drift from the runtime Zod source-of-truth (the spec documents a non-existent `events`, omits the required `name`, and the response omits `name`/`collection_pattern`/`secret`); (2) #70 — `PUT /v1/documents/:id/url` cancels the in-flight ingest job BEFORE the URL fetch, so a fetch failure (now a typed 502 after #68) leaves the document stuck `processing` with a cancelled job. Verified by a drift-guard contract test on the generated `/v1/openapi.json` and a handler test asserting a 502 does not cancel the job.

## Context

Both surfaced in the live test (build rc.54) and were filed as #69 (MEDIUM, contract drift) and #70 (MEDIUM, pre-existing ordering). #69's runtime works (the handler `safeParse`s `CreateWebhookEndpointParamsSchema`); only the published OpenAPI is wrong. #70's row is never corrupted, but the queue state is (cancel without the subsequent re-enqueue on the failure path).

## Baseline Context

### Files that will be touched

| File | LoC today | Last sha | Role | Change |
|---|---|---|---|---|
| `packages/api/src/server/handlers/webhooks.ts` | 139 | `3d012a1` | webhook routes + OpenAPI route defs (`owEndpoint`, POST/PATCH body schemas) | replace hand-written `oz` schemas with the core Zod schemas (single source of truth) |
| `packages/api/src/server/handlers/documents.ts` | 726 | (this branch) | documents routes incl. PUT `/:id/url` | move `tryCancelActiveJob` from before the fetch (`:692-693`) to after a successful fetch (before `:709`) |
| `packages/api/tests/contract/documents.contract.test.ts` | (existing) | — | HTTP contract tests | RED: PUT `/:id/url` fetch-failure does NOT cancel the job; happy path DOES |
| `packages/api/tests/contract/webhooks-openapi.contract.test.ts` | 0 | — | NEW drift-guard | RED: `/v1/openapi.json` webhook POST request requires `name`, has no `events`; response schema has `name`/`collection_pattern`/`secret` |
| `CHANGELOG.md` | — | — | public contract | two `[Unreleased] § Fixed` entries |

### Current callers / evidence

- `CreateWebhookEndpointParamsSchema` + `UpdateWebhookEndpointParamsSchema` are ALREADY imported into `webhooks.ts:19-22` (used at runtime `safeParse`); `WebhookEndpointSchema` (the response shape `{id,name,url,collection_pattern,active,secret,created_at,updated_at}`) lives at `packages/core/src/contract/webhook/endpoint.ts:16`.
- `oz` is `z` re-exported from `@hono/zod-openapi` (`webhooks.ts:18`); the core schemas use `z` from `zod` — same hoisted instance, so `createRoute` accepts them (validated at typecheck in T1.1).
- PUT `/:id/url` ordering (`documents.ts`): SSRF guard → strip userinfo → `tryCancelActiveJob` (`:692-693`) → fetch (`:698-707`) → delete chunks (`:709`) → `repository.update` (`:710`) → enqueue. The cancel reads the ORIGINAL `doc.status`/`doc.metadata` (unaffected by moving it later).

### Architecture boundaries

Both are interface-layer (handler) fixes. #69 aligns the OpenAPI doc with the domain contract (DRY — one schema, two consumers: runtime validation + spec). #70 restores the "side-effect only after the fallible step succeeds" discipline (mirrors the #68 fetch-first-mutate-second ordering). No domain/infra change.

### Glossary

- **`owEndpoint`** — the hand-written OpenAPI response schema in `webhooks.ts` (the drifted artifact).
- **drift** — OpenAPI spec ≠ runtime validation schema.
- **`tryCancelActiveJob`** — cancels the active pg-boss `ingest_document` job for a cancellable doc; returns a `409` Response on cancel failure, else `undefined`.

## Prior Art & Related Work

- **Internal (authoritative):** these are our own contract-fidelity + ordering bugs. No external prior art; DISCOVER is the current-state analysis above (Rule 3 — an external `/discover` blueprint would fabricate citations).
- `@hono/zod-openapi` `createRoute` consumes zod schemas for both validation and spec generation — reusing the domain schema is the framework-idiomatic single-source-of-truth pattern.
- #68 established the "fetch-first, mutate-second" ordering that #70 extends to the queue-cancel side-effect.

## ADRs

### ADR-1 (#69): derive the OpenAPI schemas from the core Zod schemas (single source of truth)

**Decision:** In `webhooks.ts` route defs, use `CreateWebhookEndpointParamsSchema` (POST body), `UpdateWebhookEndpointParamsSchema` (PATCH body), and `WebhookEndpointSchema` (all endpoint responses) instead of the hand-written `oz.object({url, events?})` / `oz.object({})` / `owEndpoint`. Add a drift-guard contract test asserting the generated spec matches the Zod schema keys.

**Alternatives rejected:**
- *(A) Hand-fix the `oz` schemas to mirror the real fields.* Rejected — corrects today's drift but permits it to recur (two definitions of one contract; DRY violation). The reuse eliminates the class of bug.
- *(B) Only add the drift-guard test, leave `oz` hand-written.* Rejected — a test that fails is not a fix; the spec must be correct.

### ADR-2 (#70): move `tryCancelActiveJob` after a successful fetch

**Decision:** Relocate the cancel + its `409` early-return to run AFTER `fetchDocumentContent` succeeds (immediately before the chunks-delete/update block). A fetch failure returns 502 before any cancel.

**Alternatives rejected:**
- *(A) Re-enqueue the cancelled job in the fetch-failure catch.* Rejected — more code + a race (re-enqueue vs the 502 path); the correct invariant is "don't cancel until the new content is in hand" (KISS).
- *(B) Cancel, then on fetch failure set status back with a fresh job.* Rejected — reconstructs state the un-cancel avoids needing; over-engineered.

## Dependency Graph

```
Phase 1 (#69 webhook OpenAPI schema reuse)   ─┐  (independent)
Phase 2 (#70 PUT cancel-after-fetch)         ─┘
Phase 3 (integration validation: full suite + live)
```
Phases 1 and 2 are independent (different files); both gate Phase 3.

## Phase 1: #69 — webhook OpenAPI single source of truth

### T1.1 — Route defs reuse the core Zod schemas + drift-guard test

#### Objective
The generated `/v1/openapi.json` for the webhook routes matches the runtime validation exactly.

#### Why this step (action + reasoning)
1. **What:** import `WebhookEndpointSchema` into `webhooks.ts`; set POST `request.body.schema = CreateWebhookEndpointParamsSchema`, PATCH `= UpdateWebhookEndpointParamsSchema`, and every endpoint response `schema = WebhookEndpointSchema` (list = `oz.object({items: array(WebhookEndpointSchema)})`). Remove the drifted `owEndpoint`.
2. **Why now:** the spec is a published contract; a consumer generating a client from it currently gets a 422 (sends `events`, omits `name`).

#### Files to edit
```
packages/api/src/server/handlers/webhooks.ts — reuse core schemas; drop owEndpoint drift
packages/api/tests/contract/webhooks-openapi.contract.test.ts — NEW drift-guard
```

#### Deep file dependency analysis
`CreateWebhookEndpointParamsSchema`/`UpdateWebhookEndpointParamsSchema` already imported + used at runtime, so reuse cannot diverge from validation. `WebhookEndpointSchema` is the exact response shape the handler returns (`c.json(created)`). Typecheck confirms `createRoute` accepts the zod instances.

#### TDD

RED: test_openapi_webhook_post_requires_name_and_has_no_events() — GET `/v1/openapi.json`; assert `paths['/v1/webhook_endpoints'].post.requestBody...schema.required` includes `name`, `properties` has no `events`.
RED: test_openapi_webhook_patch_body_is_update_schema() — PATCH request schema has `name`/`url`/`collection_pattern`/`active`, none required.
RED: test_openapi_webhook_response_has_name_collection_pattern_secret() — the 201/200 response schema properties include `name`, `collection_pattern`, `secret` (and no `events`).
GREEN: reuse the core schemas in the route defs.
REFACTOR: remove `owEndpoint`.
VERIFY: `pnpm --filter @usetheo/rag-api test webhooks-openapi`

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] `/v1/openapi.json` POST `/v1/webhook_endpoints` request body requires `name` and has NO `events` property — asserted by the drift-guard test.
- [ ] PATCH body schema = the update fields (all optional) — asserted.
- [ ] Endpoint response schema exposes `name`/`collection_pattern`/`secret`/timestamps, no `events` — asserted.
- [ ] The existing webhook contract + `openapi.contract.test.ts` (route existence) stay green (no regression).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` clean.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test webhooks` + openapi contract green.

## Phase 2: #70 — PUT /:id/url cancel-after-fetch

### T2.1 — Move the job cancel after a successful fetch

#### Objective
A failing fetch on PUT `/:id/url` leaves the in-flight job + document untouched.

#### Why this step (action + reasoning)
1. **What:** move the `tryCancelActiveJob(...)` call + its `if (cancelErr) return cancelErr` from before the fetch to immediately after `fetchDocumentContent` succeeds (before the chunks-delete/update block).
2. **Why now:** issue #70; the #68 fix made the fetch failure a clean 502 for the row — the queue state must be equally clean.

#### Files to edit
```
packages/api/src/server/handlers/documents.ts — reorder tryCancelActiveJob after the fetch
packages/api/tests/contract/documents.contract.test.ts — RED failure-does-not-cancel + happy-path-does-cancel
```

#### Deep file dependency analysis
`tryCancelActiveJob` reads the original `doc.status`/`doc.metadata` (captured before, unaffected by relocation). `skipEnqueue` is computed from the original status earlier — unaffected. The `409` early-return semantics are preserved (same `if (cancelErr) return cancelErr`). Moving it after the fetch means the cancel only runs when new content is in hand.

#### TDD

RED: test_put_url_fetch_failure_does_not_cancel_active_job() — a `processing` doc with `metadata.job_id`; inject a rejecting fetcher + a spy queue; PUT → 502 AND `queue.cancel` NOT called AND status stays `processing`.
RED: test_put_url_success_cancels_active_job_then_reingests() — a `processing` doc; resolving fetcher; PUT → 202 AND `queue.cancel` called once.
GREEN: relocate the cancel block.
REFACTOR: none.
VERIFY: `pnpm --filter @usetheo/rag-api test documents.contract`

#### Concurrency tests
(none — single-threaded) — single-request handler; the queue cancel is one awaited call.

#### Acceptance Criteria
- [ ] PUT `/:id/url` with a failing fetch → 502 AND `queue.cancel` NOT called AND doc status unchanged (`processing`) — asserted.
- [ ] PUT `/:id/url` with a resolving fetch → 202 AND `queue.cancel` called once (job cancelled, re-ingest enqueued) — asserted.
- [ ] The existing PUT `/url` tests stay green (no regression).
- [ ] `pnpm -r typecheck` + `pnpm -r lint` clean.

#### DoD
- [ ] `pnpm --filter @usetheo/rag-api test documents.contract` green.

## Phase 3: Integration validation

### T3.1 — Full suite + live evidence

#### Objective
Both fixes hold across the whole suite + on the real server.

#### Why this step
1. **What:** run unit+contract + integration (real PG); boot the real server and (a) GET `/v1/openapi.json` → assert webhook POST requires `name`, (b) confirm the webhook POST with `{name,url}` returns 201 and with `{url,events}` returns 422.
2. **Why now:** the mandate requires live 100%-functional evidence.

#### Files to edit
```
(none — evidence capture only)
```

#### TDD
RED: (manual live pre-fix) `/v1/openapi.json` webhook POST body lists `events`, omits `name`.
GREEN: (manual live post-fix) it requires `name`, no `events`; POST `{name,url}` → 201.
VERIFY: curl `/v1/openapi.json` + the two POST shapes.

#### Concurrency tests
(none — single-threaded)

#### Acceptance Criteria
- [ ] Live `/v1/openapi.json` webhook POST requires `name`, no `events` (evidence captured).
- [ ] Live POST `{name,url}` → 201; POST `{url,events}` → 422 (evidence captured).

#### DoD
- [ ] Evidence pasted into the implementation summary.

## Coverage Matrix

| Goal / issue claim | Task(s) |
|---|---|
| #69 POST body requires `name`, no `events` | T1.1, T3.1 |
| #69 PATCH body = update schema | T1.1 |
| #69 response schema correct (name/collection_pattern/secret) | T1.1 |
| #70 fetch failure does not cancel the job | T2.1 |
| #70 success still cancels + re-ingests | T2.1 |
| No regression (existing webhook/url tests) | T1.1, T2.1, T3.1 |
| Live evidence both fixes | T3.1 |

## Failure scenarios

External I/O touched: HTTP client (URL fetch — #70 path only).

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| Upstream HTTP (PUT /url fetch) | Fetch rejects (network/typed UrlFetchError) | injected rejecting fetcher + spy queue (contract) | 502; `queue.cancel` NOT called; doc row + status unchanged |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| zod-instance mismatch: `createRoute` may reject the core schema | Low | validated at typecheck in T1.1; fallback = `oz`-mirror the exact fields + keep the drift-guard test | impl |
| `WebhookEndpointSchema` exposes `secret` in the response schema (docs the once-returned secret) — must not imply it's always present | Low | it is `nullable`; docs match reality (secret only on create) | impl |
| Reordering the cancel changes observable timing on the success path (cancel now after fetch) | Low | success behavior identical (cancel still runs + re-enqueues); only the failure path changes (the fix) | impl |

## Unresolved Questions

- (none — both fixes are fully specified; the zod-reuse fallback is documented in Drawbacks.)

## Global DoD

- [ ] All phase DoDs green.
- [ ] `pnpm --filter @usetheo/rag-api test` (unit+contract) + `test:integration` green; `pnpm -r typecheck` + `pnpm -r lint` clean.
- [ ] `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}.
- [ ] Live evidence for both #69 and #70 captured.
- [ ] CHANGELOG `[Unreleased] § Fixed` has entries referencing #69 and #70.
- [ ] `/review` = READY_TO_MERGE; #69 and #70 commented with fix + evidence.

## Final Phase: Integration Validation

Run the full suite + the live openapi/POST checks. Not complete until the generated spec matches the runtime schema and a PUT-fetch-failure provably leaves the job un-cancelled, with the existing suites green.
