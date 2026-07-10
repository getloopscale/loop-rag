---
slug: dogfood-d1-api-exhaustive
milestone_id: DF1
created_at: 2026-07-10
goal: Dogfood every remaining /v1 HTTP route through real-infrastructure scenarios so the API surface reaches 100% coverage, verified by a green dogfood-run listing one scenario per endpoint group.
---

# Dogfood DF1 — exhaustive API (HTTP) coverage

## Goal

Add one real-infrastructure dogfood scenario per uncovered /v1 endpoint group (health, api_keys, members, webhooks, connectors, documents-lifecycle, retrievals, answers) so every one of the 59 registered routes is exercised over real HTTP + real Postgres, verified by `dogfood-run` emitting a green result with each new scenario in the evidence `scenarios[]`.

## Context

DF0 (`.claude/knowledge-base/plans/dogfood-d0-multisurface-plan.md`) shipped the multi-surface scenario contract `{ baseUrl, fetch, sdk, mcp }` and proved parity (s000, 4/4). Today only ~8% of the API is dogfooded — s000/s001 (collections) and s002 (documents/raw). The owner mandate is 100% system coverage (`ROADMAP-dogfood.md`). DF1 closes the API (HTTP) half by adding a scenario per endpoint group. It reuses the DF0 runner + the `ScenarioContext` (scenarios use `ctx.fetch`); no runner change. Complies with `rules/testing.md` (real-infra E2E, no mocks — dogfood invariant), the WARN-only dogfood invariant (`rules/dogfood-run-golden-rule.md § 4`), and `rules/architecture.md` (scenarios are ops-infra, no production-code change).

## Baseline Context

### Files that will be touched

| File | LoC today | git sha | What it is / why touched |
|---|---|---|---|
| `packages/api/dogfood/scenarios/s003-vector-retrieval-top1/scenario.ts` | 0 (NEW) | 6dc9515 | Placeholder today; implement POST `/v1/retrievals` over a seeded corpus. |
| `packages/api/dogfood/scenarios/s004-answer-with-citations/scenario.ts` | 0 (NEW) | 6dc9515 | Placeholder; POST `/v1/answers` + `/v1/answers/stream`. |
| `packages/api/dogfood/scenarios/s006-webhook-endpoints/scenario.ts` | 0 (NEW) | 6dc9515 | Webhook endpoints CRUD + deliveries list (no OpenAI). |
| `packages/api/dogfood/scenarios/s007-documents-lifecycle/scenario.ts` | 0 (NEW) | 6dc9515 | GET/PATCH/DELETE documents + content/summary/chunks/elements + retry (no OpenAI for the metadata ops). |
| `packages/api/dogfood/scenarios/s008-api-keys/scenario.ts` | 0 (NEW) | 6dc9515 | POST/GET/DELETE `/v1/api_keys` (no OpenAI). |
| `packages/api/dogfood/scenarios/s009-members/scenario.ts` | 0 (NEW) | 6dc9515 | POST/GET/PATCH/DELETE `/v1/members` (no OpenAI). |
| `packages/api/dogfood/scenarios/s010-connectors-connect/scenario.ts` | 0 (NEW) | 6dc9515 | POST `/v1/connectors/{provider}/connect` for the api-key providers + sync route (no OpenAI). |
| `packages/api/dogfood/scenarios/s011-health-analytics/scenario.ts` | 0 (NEW) | 6dc9515 | GET `/v1/healthz`, `/v1/ping`, `/v1/analytics` + admin keys (no OpenAI). |

### Current callers / dependents

- Scenarios are glob-discovered by `packages/api/dogfood/runner.ts:344` (`s*/scenario.ts`), invoked with the DF0 `ScenarioContext`. Adding scenario folders needs NO runner change.
- The routes are registered in `packages/api/src/server/app.ts` + `packages/api/src/server/handlers/*` (59 `/v1` routes enumerated 2026-07-10). Scenarios call them via `ctx.fetch` — no handler change.
- The dogfood key's workspace + `THEORAG_API_KEY` bridge (`runner.ts:187`) authorizes every route; scenarios reuse the pre-authenticated `ctx.fetch`.

### Domain glossary

- **Endpoint group** — a set of routes sharing a resource (e.g., all `/v1/api_keys*`), covered by one scenario.
- **Non-OpenAI scenario** — a scenario whose routes never invoke the embedder/LLM (health, api_keys, members, webhooks, connectors-connect, document metadata) — deterministic + free.
- **Sub-case** — one asserted route interaction inside a scenario (the `passed`/`failed` unit of `ScenarioResult`).

### Architecture boundaries affected

- **No production-code change** — DF1 adds ops-infra scenarios only. The routes + handlers are unchanged.
- **Package:** `packages/api/dogfood/scenarios/**` only.

## Prior Art & Related Work

- **DF0** — the `ScenarioContext` + runner these scenarios consume; s000/s001/s002 are the shape template.
- **Route inventory 2026-07-10** — 59 `/v1` routes enumerated from `packages/api/src/server/`.
- **Memory** [[feedback-sdk-review-against-live-handlers]] — route-name tests prove paths, not payloads; these HTTP scenarios assert real status + shape end-to-end.

## Dependencies

No new dependency — scenarios use `ctx.fetch` only.

| Dependency | Version | Why | Rule 9 |
|---|---|---|---|
| (none) | — | scenarios reuse the DF0-injected `fetch` | no new dep |

CVE posture: no dependency change ⇒ no new CVE surface.

## ADRs

### D1 — One scenario per endpoint group, non-OpenAI first

**Decision:** cover the 59 routes with 8 scenarios grouped by resource; implement the non-OpenAI groups first (health, api_keys, members, webhooks, connectors-connect, document-metadata) then the OpenAI ones (retrievals, answers, url/file ingest).

**Rationale:** grouping by resource keeps each scenario cohesive + reviewable; non-OpenAI-first delivers the largest deterministic coverage per effort with zero cost, de-risking the OpenAI-bound ones which need a seeded corpus + a cost ceiling.

**Alternatives considered:** one scenario per route (65+ folders — churny, low cohesion); one mega-scenario (opaque failures). Rejected.

**Consequences:** the OpenAI scenarios (s003/s004) carry a small metered cost; they seed + tear down their own corpus.

### D2 — Assert status + shape, tolerate data variance

**Decision:** each sub-case asserts the HTTP status code + the response's structural shape (id pattern, required fields), NOT exact data values (which vary per run).

**Rationale:** dogfood proves the route works end-to-end on real infra; asserting volatile data would make scenarios flaky. Mirrors s001's `col_` id-pattern assertions.

**Alternatives considered:** golden-response snapshots — rejected (flaky across runs + infra).

**Consequences:** scenarios prove reachability + contract shape, not business-logic correctness (that is unit/integration test territory).

## Dependency Graph

```
Phase 1 (non-OpenAI, deterministic, free)
  T1.1 s011 health/ping/analytics/admin-keys
  T1.2 s008 api_keys CRUD
  T1.3 s009 members CRUD
  T1.4 s006 webhook endpoints CRUD + deliveries
  T1.5 s010 connectors connect (api-key providers) + sync
  T1.6 s007 documents lifecycle (metadata: get/patch/delete/content/summary/chunks/elements/retry)
     ↓ (all independent; batched)
Phase 2 (OpenAI-bound; seed a corpus)
  T2.1 s003 retrievals over a seeded corpus
  T2.2 s004 answers + answers/stream
     ↓
Phase 3
  T3.1 integration validation: dogfood-run green with all new scenarios in evidence
```

Phase 1 tasks are mutually independent (batched). Phase 2 depends on a seeded corpus (built in T2.1). Phase 3 gates handoff.

## Phase 1 — Non-OpenAI endpoint groups

### T1.1 — s011 health / ping / analytics / admin-keys scenario

#### Why this step
**Action:** add `scenarios/s011-health-analytics/scenario.ts` with sub-cases: GET `/v1/healthz` → 200 + `status` field; GET `/v1/ping` → 200; GET `/v1/analytics` → 200 + object; POST `/v1/admin/keys` → 201 + key id, GET `/v1/admin/keys` → 200 list, POST `/v1/admin/keys/:id/rotate` → 200, DELETE `/v1/admin/keys/:id` → 204/200.
**Reasoning:** the cheapest, most deterministic routes — proves the new-scenario pattern for a fresh endpoint group and knocks out health + admin coverage.

#### Files to edit
- `packages/api/dogfood/scenarios/s011-health-analytics/scenario.ts` (NEW).

#### TDD
- RED (integration, via dogfood-run) `test_health_analytics_admin_routes_reachable`: **Given** the wired context, **When** the scenario calls each route via `ctx.fetch`, **Then** `expect(healthzStatus).toBe(200)` AND `expect(pingStatus).toBe(200)` AND `expect(analyticsStatus).toBe(200)` AND the admin-key create returns 201 with an id — fails first because the scenario does not exist.
- GREEN: implement the scenario.
- REFACTOR: a `check(status, expected)` sub-case helper.

#### Concurrency tests
`(none — single-threaded)` — sub-cases run sequentially against one server.

#### Acceptance criteria
- The scenario asserts `GET /v1/healthz` returns HTTP 200 with a `status` field, `GET /v1/ping` returns 200, and `GET /v1/analytics` returns 200 with a JSON object.
- The admin-keys sub-cases assert create → 201 (id present), list → 200, rotate → 200, delete → 204 or 200.
- `grep -c "mock\|stub\|vi\.fn" scenario.ts` returns 0 (real infra only).

#### DoD
- `pnpm --filter @usetheo/rag-api dogfood-run` discovers s011 and it returns `outcome: 'pass'`.

### T1.2 — s008 api_keys CRUD scenario

#### Why this step
**Action:** add `scenarios/s008-api-keys/scenario.ts`: POST `/v1/api_keys` → 201 (id + key shape), GET `/v1/api_keys` → 200 list containing the created id, GET `/v1/api_keys/:id` → 200, DELETE `/v1/api_keys/:id` → 204/200, GET after delete → 404.
**Reasoning:** api-key lifecycle is a core self-serve journey; pure CRUD, no OpenAI.

#### Files to edit
- `packages/api/dogfood/scenarios/s008-api-keys/scenario.ts` (NEW).

#### TDD
- RED (integration) `test_api_key_crud_lifecycle`: **Given** the context, **When** the scenario creates then reads then deletes an api key, **Then** `expect(createStatus).toBe(201)` AND `expect(listIds).toContain(createdId)` AND `expect(getAfterDeleteStatus).toBe(404)` — fails first (scenario absent).
- GREEN: implement.
- REFACTOR: reuse the s011 `check` helper.

#### Concurrency tests
`(none — single-threaded)`.

#### Acceptance criteria
- POST `/v1/api_keys` returns 201 with an id; the created id appears in `GET /v1/api_keys`; `GET /v1/api_keys/:id` returns 200.
- After DELETE, `GET /v1/api_keys/:id` returns 404 (the delete is observable).
- No mock/stub in the scenario.

#### DoD
- `dogfood-run` shows s008 `outcome: 'pass'`.

### T1.3 — s009 members + T1.4 s006 webhooks + T1.5 s010 connectors + T1.6 s007 documents-lifecycle

#### Why this step
**Action:** add the four remaining non-OpenAI scenarios, each a resource CRUD/lifecycle over `ctx.fetch`: `s009-members` (POST/GET/PATCH/DELETE `/v1/members`), `s006-webhook-endpoints` (POST/GET/GET:id/PATCH/DELETE `/v1/webhook_endpoints` + GET `/v1/webhook_deliveries`), `s010-connectors-connect` (POST `/v1/connectors/{github,s3,zendesk,web}/connect` with valid config + a 422 negative + POST `/v1/connectors/:id/sync`), `s007-documents-lifecycle` (seed a raw doc, then GET `/v1/documents`, GET `:id`, PATCH `:id`, GET `:id/content`, GET `:id/summary`, GET `:doc_id/chunks`, GET `:doc_id/elements`, GET `/v1/chunks/:id`, GET `/v1/elements/:id`, POST `:id/retry`, DELETE `:id`).
**Reasoning:** these cover the bulk of the remaining routes deterministically without OpenAI (the doc-metadata reads work on an already-ingested doc; the s007 seed reuses `/v1/documents/raw`).

#### Files to edit
- `packages/api/dogfood/scenarios/s009-members/scenario.ts` (NEW), `.../s006-webhook-endpoints/scenario.ts` (NEW), `.../s010-connectors-connect/scenario.ts` (NEW), `.../s007-documents-lifecycle/scenario.ts` (NEW).

#### TDD
- RED (integration) `test_members_webhooks_connectors_documents_reachable`: **Given** the context, **When** each scenario runs its resource lifecycle, **Then** each asserts the create → 201 / list-contains-id / delete-then-404 shape with `expect(status).toBe(...)` per sub-case — fails first (scenarios absent).
- GREEN: implement the four scenarios.
- REFACTOR: extract a shared `crudLifecycle(ctx, path, createBody)` helper where the resources are uniform.

#### Concurrency tests
`(none — single-threaded)`.

#### Failure scenarios
Covered in `## Failure scenarios` — each scenario tolerates a route returning a typed 4xx (asserts the specific expected status, never throws out of the runner).

#### Acceptance criteria
- `s009-members`, `s006-webhook-endpoints`, `s010-connectors-connect`, `s007-documents-lifecycle` each return `outcome: 'pass'` under `dogfood-run`.
- Each scenario's header comment lists the `/v1` routes it covers, and the T3.1 guard `test_every_api_route_is_dogfooded` reports 0 uncovered non-OpenAI routes (`expect(uncovered).toEqual([])`).
- No scenario constructs a mock/stub.

#### DoD
- `dogfood-run` lists s006–s011 all `pass`; `grep -rc "mock\|vi\.fn" scenarios/s0{06,07,08,09,10,11}*/scenario.ts` returns 0.

## Phase 2 — OpenAI-bound endpoint groups

### T2.1 — s003 retrievals over a seeded corpus

#### Why this step
**Action:** add `scenarios/s003-vector-retrieval-top1/scenario.ts`: create a collection, ingest 2 raw docs via `/v1/documents/raw`, poll until `ready`, POST `/v1/retrievals` with a query, assert 200 + the top result is the expected document (gold), and assert p95 latency is recorded.
**Reasoning:** retrievals is the core RAG journey; it needs real embeddings (OpenAI) + a seeded corpus, so it seeds + polls its own fixtures.

#### Files to edit
- `packages/api/dogfood/scenarios/s003-vector-retrieval-top1/scenario.ts` (NEW).

#### TDD
- RED (integration) `test_retrieval_returns_gold_doc_top1`: **Given** a seeded 2-doc corpus, **When** POST `/v1/retrievals` runs with a query matching doc A, **Then** `expect(status).toBe(200)` AND `expect(results[0].document_id).toBe(goldDocId)` — fails first (scenario absent / corpus not seeded).
- GREEN: implement seed + poll + retrieve.
- REFACTOR: a `pollUntilReady(ctx, docId, timeoutMs)` helper.

#### Concurrency tests
`(none — single-threaded)` — the scenario seeds then queries sequentially.

#### Failure scenarios
Covered in `## Failure scenarios` — OpenAI 429 / ingest 5xx marks the sub-case `fail` (never throws); the WARN-only invariant keeps the run non-blocking.

#### Acceptance criteria
- After seeding + polling to `ready`, POST `/v1/retrievals` returns 200 and `results[0].document_id` equals the gold doc id.
- The returned `ScenarioResult.duration_ms` is a number > 0 and the retrieval sub-case asserts `expect(status).toBe(200)`.
- The scenario ends with `DELETE /v1/collections/:id` and asserts a subsequent `GET` of that id returns 404 (`expect(status).toBe(404)`).

#### DoD
- `THEORAG_PG_URI=… OPENAI_API_KEY=… dogfood-run` shows s003 `outcome: 'pass'`.

### T2.2 — s004 answers + answers/stream

#### Why this step
**Action:** add `scenarios/s004-answer-with-citations/scenario.ts`: over the seeded corpus, POST `/v1/answers` → 200 + non-empty `answer` + ≥1 `citation`; POST `/v1/answers/stream` → a 200 SSE stream whose concatenated deltas are non-empty and end with a done event.
**Reasoning:** answer generation (sync + streaming) is the top RAG journey; needs the LLM (OpenAI).

#### Files to edit
- `packages/api/dogfood/scenarios/s004-answer-with-citations/scenario.ts` (NEW).

#### TDD
- RED (integration) `test_answer_has_citations_and_stream_yields_deltas`: **Given** the seeded corpus, **When** POST `/v1/answers` and POST `/v1/answers/stream` run, **Then** `expect(answerStatus).toBe(200)` AND `expect(citations.length).toBeGreaterThan(0)` AND `expect(streamedText.length).toBeGreaterThan(0)` — fails first (scenario absent).
- GREEN: implement both paths (SSE parse for the stream).
- REFACTOR: reuse the s003 seed helper.

#### Concurrency tests
`(none — single-threaded)`.

#### Failure scenarios
Covered in `## Failure scenarios` — an LLM 429/timeout marks the sub-case `fail`, WARN-only.

#### Acceptance criteria
- POST `/v1/answers` returns 200 with a non-empty `answer` string and at least one citation referencing a seeded chunk/document.
- POST `/v1/answers/stream` returns a 200 SSE response whose concatenated `delta` text is non-empty and terminates with a `done` event.
- The scenario seeds its own corpus via `/v1/documents/raw` and deletes it at the end, asserting `expect(getAfterDeleteStatus).toBe(404)`.

#### DoD
- `dogfood-run` shows s004 `outcome: 'pass'`.

## Phase 3 — Integration validation

### T3.1 — dogfood-run green with full API coverage

#### Why this step
**Action:** run `dogfood-run`; confirm every new scenario (s003, s004, s006–s011) plus s000–s002 appears in the evidence `scenarios[]` with `outcome: 'pass'`, and write the coverage note mapping the 59 routes to scenarios. Write the implementation summary.
**Reasoning:** the eat-your-own-cooking gate — DF1 is done only when a real dogfood-run exercises the whole API surface green.

#### Files to edit
- `packages/api/dogfood/d1-coverage.test.ts` (NEW) — a guard asserting every non-OpenAI `/v1` route string appears in some `scenarios/**/scenario.ts`.

#### TDD
- RED `test_every_api_route_is_dogfooded`: **Given** the enumerated `/v1` route list, **When** the guard scans `scenarios/**/scenario.ts`, **Then** `expect(uncoveredRoutes).toEqual([])` for the non-OpenAI routes (OpenAI routes covered by s003/s004) — fails first until the scenarios exist.
- GREEN: the Phase 1/2 scenarios make it pass.

#### Concurrency tests
`(none — single-threaded)`.

#### Acceptance criteria
- `pnpm --filter @usetheo/rag-api test` green; `typecheck` 0; `lint` 0; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}, `hard_caps_triggered: []`.
- A real `dogfood-run` lists s000–s011 with each new scenario `outcome: 'pass'` (or, for OpenAI-bound ones, WARN-tolerated on transient 429).
- CHANGELOG updated; the coverage guard `test_every_api_route_is_dogfooded` passes (0 uncovered non-OpenAI routes).

#### DoD
- All gates green; implementation summary at `.claude/knowledge-base/implementations/dogfood-d1-api-exhaustive-implementation.md` with the route→scenario coverage map.

## Coverage Matrix

| Goal claim / DF1 DoD item | Task(s) |
|---|---|
| health/ping/analytics/admin routes dogfooded | T1.1 |
| api_keys CRUD dogfooded | T1.2 |
| members / webhooks / connectors / documents-lifecycle dogfooded | T1.3 |
| retrievals dogfooded over a real corpus | T2.1 |
| answers + streaming dogfooded | T2.2 |
| every /v1 route covered; dogfood-run green; gates + coverage guard | T3.1 |

**Coverage: 6/6 DoD items mapped (100%).**

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| OpenAI-bound scenarios (s003/s004) flake on 429/timeout. | MEDIUM | Marked `fail` per sub-case (never throw); WARN-only invariant keeps the run non-blocking; retriable next run. | plan owner |
| Connectors connect needs valid-ish provider config to reach 201. | MEDIUM | s010 uses the api-key providers (github/s3/zendesk/web) with synthetic-but-well-formed config + a 422 negative; OAuth providers asserted only for the 422/redirect contract. | plan owner |
| Document lifecycle ops (content/summary/chunks) require an ingested doc. | LOW | s007 seeds a raw doc + polls to `ready` before the read ops (reuses the s002 ingest path). | plan owner |
| Scenario count growth slows each dogfood-run. | LOW | Non-OpenAI scenarios are milliseconds; only s003/s004 add real latency; acceptable for an ops gate. | plan owner |

## Unresolved Questions

- Whether the OAuth connector connect routes (google-drive/notion/slack/microsoft-365/dropbox/gmail/box/salesforce) can be dogfooded past the redirect without live OAuth — for DF1 they are asserted at the 422-validation + redirect-contract level only; full-OAuth dogfood is a documented follow-up. (Not blocking.)

## Failure scenarios

External I/O touched: the HTTP API (all routes) + Postgres + OpenAI (s003/s004 only).

- **A route returns an unexpected status.** Failure mode: e.g. `/v1/analytics` returns 500. The scenario's sub-case asserts the expected status and marks itself `fail` with the actual status in `error` — never throws out of the runner (`runner.ts:353` converts a throw to `outcome: 'fail'`).
- **OpenAI 429 during s003/s004.** Failure mode: ingest or answer returns 503/429. The sub-case is marked `fail`; the run verdict maps to WARN (dogfood-run-golden-rule § 4) — never blocks.
- **Seeded doc never reaches `ready` (worker down).** Failure mode: `pollUntilReady` times out. The scenario marks the dependent sub-cases `fail` with a `timeout` reason; the run continues.

## Global Definition of Done

- [ ] T1.1–T3.1 committed atomically referencing the task id.
- [ ] `pnpm --filter @usetheo/rag-api test` green; a real `dogfood-run` lists s000–s011, each new scenario `pass` (OpenAI ones WARN-tolerated on transient 429).
- [ ] `typecheck` 0; `lint` 0; `/code-quality` ∈ {PASS, PASS_WITH_CAVEATS}, `hard_caps_triggered: []`.
- [ ] The coverage guard asserts 0 uncovered non-OpenAI `/v1` routes.
- [ ] No new dependency (`git diff packages/api/package.json` empty).
- [ ] CHANGELOG updated; implementation summary + route→scenario map written; `/review` = READY_TO_MERGE.
