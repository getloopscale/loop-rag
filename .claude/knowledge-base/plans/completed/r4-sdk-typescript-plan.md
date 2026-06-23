# Plan: `@usetheo/rag-sdk` — hand-written TypeScript client over the `/v1` API

> **Version 1.1** (edge-cases absorbed 2026-06-22: EC-1 baseURL host-root invariant fixes double-`/v1`; EC-2 FormData multipart body for `POST /v1/documents`; EC-3 `stream()` checks `res.ok` before reading SSE; EC-4/EC-5/EC-6 added as RED tests; EC-7 no-mid-stream-retry documented) — Build a new monorepo package `@usetheo/rag-sdk`: a hand-written, zero-runtime-dependency TypeScript client over the 39 stable `/v1` routes, implementing the 7 ADRs of blueprint `r4-sdk-typescript` (injectable-fetch transport, Bearer auth, status→class error hierarchy aligned to rc.31, retry with backoff+jitter honoring `Retry-After`, resource namespaces, SSE `answers.stream()`, cursor auto-pagination). Removes the need for consumers to hand-roll `fetch`. Validated by a contract test that cross-checks the SDK's route manifest against the live `GET /v1/openapi.json` spec.

## Goal

> Enable application developers to call the Theo RAG API through a typed client so that they stop hand-rolling `fetch`, measured by `pnpm --filter @usetheo/rag-sdk test` returning green with the OpenAPI contract test asserting 100% of `GET /v1/openapi.json` non-exempt paths are covered by an SDK method.

## Context

R4.2 (SDK TypeScript) is the next roadmap milestone chosen for end-user value. Today a developer integrating Theo writes raw `fetch` against 39 `/v1` routes — re-implementing auth headers, error mapping, retries, pagination loops, and SSE parsing every time. The REST surface is **stable**: rc.29 shipped the public OpenAPI contract (`GET /v1/openapi.json`), rc.31 the global error handler (SQLSTATE→HTTP + `Retry-After`), rc.32 hybrid retrieval, rc.33 SSE answers, rc.34 reranking. The discovery cycle (blueprint `r4-sdk-typescript`, verdict SHIPPABLE 99.7) studied openai-node, stripe-node, and inngest-js and produced 7 ADRs that this plan implements. Per Unbreakable Rule 9 (Não Reinvente), the design borrows proven patterns; per `architecture.md` (DIP) the transport is an injectable seam.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/sdk/package.json` (NEW) | 0 | — | (NEW) package manifest — zero runtime deps, vitest, build script | `name: @usetheo/rag-sdk`, `type: module`, `dependencies: {}` |
| `packages/sdk/tsconfig.json` (NEW) | 0 | — | (NEW) typecheck config (strict, NodeNext) | mirrors `packages/api/tsconfig.json` strictness |
| `packages/sdk/tsconfig.build.json` (NEW) | 0 | — | (NEW) emit config → `dist/` (ESM + d.ts) | external consumers resolve compiled output |
| `packages/sdk/vitest.config.ts` (NEW) | 0 | — | (NEW) vitest runner config | discovers `src/**/*.test.ts` + `tests/**/*.test.ts` |
| `packages/sdk/src/index.ts` (NEW) | 0 | — | (NEW) public entrypoint — exports `RagClient` + error classes + types | barrel only; no logic |
| `packages/sdk/src/client.ts` (NEW) | 0 | — | (NEW) `RagClient` core: transport seam, auth, baseURL, `request()` | `request()` is the single HTTP chokepoint |
| `packages/sdk/src/errors.ts` (NEW) | 0 | — | (NEW) error hierarchy + status→class factory | `instanceof`-checkable; status map matches rc.31 |
| `packages/sdk/src/retry.ts` (NEW) | 0 | — | (NEW) retry policy: backoff + jitter + `Retry-After` | injectable `sleep`/`random` for deterministic tests |
| `packages/sdk/src/pagination.ts` (NEW) | 0 | — | (NEW) `CursorPage<T>` AsyncIterable | one cursor style (`has_more` + `next`) |
| `packages/sdk/src/streaming.ts` (NEW) | 0 | — | (NEW) SSE `Stream<AnswerDelta>` parser + abort | parses `event:`/`data:` framing; `done` terminates |
| `packages/sdk/src/resource.ts` (NEW) | 0 | — | (NEW) `APIResource` base (back-ref to client) | resources never touch transport directly |
| `packages/sdk/src/resources/collections.ts` (NEW) | 0 | — | (NEW) collections resource (CRUD) | maps to `/v1/collections*` |
| `packages/sdk/src/resources/documents.ts` (NEW) | 0 | — | (NEW) documents resource (CRUD + raw/url/file + content) | maps to `/v1/documents*` |
| `packages/sdk/src/resources/chunks.ts` (NEW) | 0 | — | (NEW) chunks resource (read + list) | maps to `/v1/chunks*`, `/v1/documents/{id}/chunks` |
| `packages/sdk/src/resources/elements.ts` (NEW) | 0 | — | (NEW) elements resource (read + list) | maps to `/v1/elements*`, `/v1/documents/{id}/elements` |
| `packages/sdk/src/resources/retrievals.ts` (NEW) | 0 | — | (NEW) retrievals resource (create) | maps to `POST /v1/retrievals` |
| `packages/sdk/src/resources/answers.ts` (NEW) | 0 | — | (NEW) answers resource (`create` + `stream`) | maps to `POST /v1/answers`, `/v1/answers/stream` |
| `packages/sdk/src/resources/webhooks.ts` (NEW) | 0 | — | (NEW) webhook_endpoints (CRUD) + deliveries (list) | maps to `/v1/webhook_endpoints*`, `/v1/webhook_deliveries` |
| `packages/sdk/src/resources/api-keys.ts` (NEW) | 0 | — | (NEW) api_keys resource (create/list/delete) | maps to `/v1/api_keys*` |
| `packages/sdk/src/resources/members.ts` (NEW) | 0 | — | (NEW) members resource (list/add/update/remove) | maps to `/v1/members*` |
| `packages/sdk/src/routes.ts` (NEW) | 0 | — | (NEW) route manifest `[method, pathTemplate] → resource.method` | single source for the contract test |
| `packages/sdk/src/client.test.ts` (NEW) | 0 | — | (NEW) RED tests for client core | — |
| `packages/sdk/src/errors.test.ts` (NEW) | 0 | — | (NEW) RED tests for error factory | — |
| `packages/sdk/src/retry.test.ts` (NEW) | 0 | — | (NEW) RED tests for retry policy | — |
| `packages/sdk/src/pagination.test.ts` (NEW) | 0 | — | (NEW) RED tests for CursorPage | — |
| `packages/sdk/src/streaming.test.ts` (NEW) | 0 | — | (NEW) RED tests for SSE Stream + abort | — |
| `packages/sdk/src/resources/collections.test.ts` (NEW) | 0 | — | (NEW) RED tests for representative CRUD resource | — |
| `packages/sdk/src/resources/answers.test.ts` (NEW) | 0 | — | (NEW) RED tests for answers create + stream | — |
| `packages/sdk/tests/contract/openapi-sdk.contract.test.ts` (NEW) | 0 | — | (NEW) cross-check route manifest vs `GET /v1/openapi.json` | every non-exempt spec path covered |
| `pnpm-workspace.yaml` | 3 | `(current)` | workspace globs (`packages/*`) | already globs `packages/*` — no edit needed (verified) |
| `CHANGELOG.md` | — | `fe0b2f0` | public contract | `[Unreleased] § Added` entry |

### Current callers / dependents

- **Symbol:** `RagClient` (NEW) — first consumers are external apps + (future) our dogfood runner. No existing caller; this is a new public package.
- **Symbol:** `createApp` in `packages/api/src/server/app.ts` — used by the contract test (T4.1) as a devDependency to boot an in-memory app and fetch `/v1/openapi.json`. Production callers unchanged.
- **Symbol:** `ALL_V1_ROUTES` in `packages/api/tests/contract/openapi.contract.test.ts:20` — the canonical `[method, path]` list (reference for the SDK route manifest; the SDK does NOT import it — it builds its own manifest and the contract test reconciles both against the live spec).
- **Type-only:** `Answer`, `AnswerDelta`, `Citation`, `CreateAnswerParams` from `@usetheo/rag/contract/answer` + `@usetheo/rag/domain/pipeline`; `Collection`, `Document`, `Chunk`, `Element`, `Retrieval` types from `@usetheo/rag/contract/*`. Imported with `import type` (erased at build — preserves zero-runtime-dep).
- **External (other repos):** yes — this IS the public API consumed by other repos. The contract is the `/v1` OpenAPI spec.

### Domain glossary

- **resource namespace** — a client field exposing typed methods for one API domain (`client.collections.create()`), per blueprint § T1.
- **transport seam** — the injectable `fetch` function the client calls; default is global `fetch` (blueprint § D2).
- **CursorPage** — an `AsyncIterable<T>` wrapping one page of a cursor-paginated list (`has_more` + `next`), auto-fetching subsequent pages (blueprint § D6).
- **AnswerDelta** — the discriminated-union SSE event from `answerStream()`: `{type:'delta'}` | `{type:'citations'}` | `{type:'done'}` (defined `packages/core/src/domain/pipeline/types.ts:98`).
- **status→class factory** — function mapping an HTTP status code to the matching error subclass (blueprint § D3).

### Architecture boundaries affected

- **New package boundary**: `packages/sdk` depends on `@usetheo/rag` for **types only** (`import type`) — no runtime edge, honoring `architecture.md § 2` (depend on abstractions; the SDK does not import API internals).
- **DIP at the transport boundary** (`architecture.md § 2`): the SDK declares a `FetchLike` interface and the composition root (the `RagClient` constructor) injects the concrete `fetch`. No deep code reaches for a global.
- **No inward dependency from the API on the SDK** — the SDK sits at the outermost ring; `packages/api` never imports `packages/sdk` (the contract test's devDep on the API is the only edge, and it points inward, which is allowed for a test).

## Prior Art & Related Work

- **Internal blueprint** `.claude/knowledge-base/discoveries/blueprints/r4-sdk-typescript-blueprint.md` (verdict SHIPPABLE 99.7) — this plan implements its ADRs D1–D7 and answers Q1–Q6 (referenced as "blueprint § X" per-task below; full path here is the authoritative source).
- **Reference projects** (read-only, `knowledge-base/references/`): `openai-node` (error tree `src/core/error.ts:129`, retry `src/client.ts:1040`, SSE `src/core/streaming.ts:34`, pagination `src/core/pagination.ts:157`), `stripe-node` (resource base `src/StripeResource.ts:59`, retry `src/RequestSender.ts:316`), `inngest-js` (vitest+biome tooling `packages/inngest/package.json:16`).
- **Internal sibling** `packages/api/tests/contract/openapi.contract.test.ts:20` (`ALL_V1_ROUTES`) — the route-coverage assertion shape the SDK contract test mirrors.
- **External literature**: MDN `fetch` / `ReadableStream` / `AbortController` (Web Platform, stable URLs) for the transport + SSE + cancellation primitives.

## Objective

- [ ] Sub-goal 1 — `packages/sdk` package builds + typechecks + tests green in the monorepo
- [ ] Sub-goal 2 — `RagClient` core: injectable transport, Bearer auth, baseURL, single `request()` chokepoint
- [ ] Sub-goal 3 — `instanceof`-checkable error hierarchy with a status→class factory matching rc.31 statuses
- [ ] Sub-goal 4 — retry policy: retries 429/5xx/connection, backoff+jitter, honors `Retry-After`, `maxRetries` default 2
- [ ] Sub-goal 5 — all 9 resource namespaces expose typed methods covering the 39 `/v1` routes
- [ ] Sub-goal 6 — `answers.stream()` yields `AsyncIterable<AnswerDelta>` over SSE with abort support
- [ ] Sub-goal 7 — `CursorPage<T>` auto-pagination for list endpoints
- [ ] Sub-goal 8 — contract test asserts SDK route manifest covers 100% of non-exempt `GET /v1/openapi.json` paths

## ADRs

### D1 — Hand-write the SDK (no codegen toolchain)

**Decision:** Author the SDK by hand (typed resource clients) rather than via Stainless/OpenAPI codegen.

**Rationale:** 39 stable routes + Zod contracts we already own; codegen amortizes only across hundreds of endpoints with a dedicated SDK team (blueprint § D1). KISS + Unbreakable Rule 9 (adopting heavy codegen machinery for 39 routes is the anti-pattern, not the win).

**Alternatives considered:** Stainless codegen (rejected — external SaaS dep for a small surface); `openapi-typescript` + generic wrapper (rejected — loses ergonomic resource namespaces).

**Consequences:** we own every line; adding a route = adding a method; manual API-sync risk is mitigated by the T4.1 contract test.

### D2 — Transport is an injectable seam (DIP)

**Decision:** `RagClient` accepts an optional `fetch: FetchLike` (default global `fetch`); all HTTP flows through one private `request()`.

**Rationale:** `architecture.md § 2` (DIP). openai-node proves it enables zero-dep testing — assert on the built `Request`, inject a fake `fetch` (blueprint § Q6, `openai-node/tests/index.test.ts:22`).

**Alternatives considered:** hard-code `fetch` (rejected — untestable without network/nock); depend on `axios`/`undici` (rejected — adds a runtime dep the reference SDKs avoid).

**Consequences:** zero runtime deps; tests use a fake `fetch`; advanced users inject a custom transport.

### D3 — Error hierarchy mirrors openai-node, aligned to rc.31 statuses

**Decision:** `RagError` → `RagAPIError` → status subclasses (`BadRequestError` 400, `AuthenticationError` 401, `PermissionDeniedError` 403, `NotFoundError` 404, `ConflictError` 409, `UnprocessableEntityError` 422, `RateLimitError` 429, `InternalServerError` ≥500) + `RagConnectionError`/`RagConnectionTimeoutError`/`RagUserAbortError`. A factory builds the right subtype from the response status.

**Rationale:** openai-node's tree (blueprint § Q2, `openai-node/src/core/error.ts:129`) already matches our emitted statuses (rc.31: 23505→409, 23503→422, 40001→503). Typed errors enable `catch (e instanceof RateLimitError)`. Unbreakable Rule 8 (typed errors, fail-clear).

**Alternatives considered:** single `RagError` with `.status` field (rejected — forces numeric matching, worse DX); stripe's factory-function dispatch (rejected — class-per-status is cleaner in TS).

**Consequences:** `instanceof`-checkable errors; the factory is the one extension point; `Retry-After` rides on `RateLimitError`/`InternalServerError`.

### D4 — Retry with exponential backoff + jitter, honoring `Retry-After`

**Decision:** Retry 429/5xx/connection errors; backoff `min(base·2^n, cap)` × jitter; `maxRetries` default 2; honor `Retry-After` (seconds + HTTP-date). Inject `sleep` + `random` for deterministic tests.

**Rationale:** both reference SDKs converge here (blueprint § Q2, `openai-node/src/client.ts:1040`, `stripe-node/src/RequestSender.ts:316`); our rc.31 handler emits `Retry-After` on transient 503 — the SDK must honor it. Unbreakable Rule 8 (retry with ceiling + backoff, never infinite).

**Alternatives considered:** no retries (rejected — transient 503s expected); infinite retries (rejected — Rule 8 anti-pattern); fixed delay (rejected — thundering herd).

**Consequences:** resilient by default; `maxRetries: 0` opt-out; only idempotent verbs retried by default (GET + ingest 202-POSTs documented as safe).

### D5 — SSE streaming via an openai-node-style `Stream` AsyncIterable

**Decision:** `client.answers.stream(params)` returns `AsyncIterable<AnswerDelta>` parsing `event: delta|citations|done`; `done` terminates; `event: error` becomes a thrown `RagAPIError`; an `AbortController` cancels (closes the body → server AbortSignal fires per rc.33).

**Rationale:** our `/v1/answers/stream` (rc.33, `packages/api/src/server/handlers/answers-stream.ts:143`) emits exactly the framing openai-node's `Stream.fromSSEResponse()` consumes (blueprint § Q3, `openai-node/src/core/streaming.ts:34`).

**Alternatives considered:** callback/EventEmitter API (rejected — `for await` is the modern idiom); raw `ReadableStream` to the user (rejected — leaks transport, no typed deltas).

**Consequences:** symmetrical `answers.create` (sync) + `answers.stream` (SSE); abort wired to the server's cost-control path.

### D6 — Cursor auto-pagination for list endpoints

**Decision:** List endpoints return `CursorPage<T>` implementing `AsyncIterable<T>` with `has_more` + `next`; `for await (const x of client.documents.list())` auto-fetches pages.

**Rationale:** our list endpoints are cursor-paginated; openai-node's `CursorPage` (blueprint § Q3, `openai-node/src/core/pagination.ts:157`) is the minimal AsyncIterable contract; stripe's multi-iterator zoo is more than we need (one cursor style).

**Alternatives considered:** return raw `{data,has_more,next}` (rejected — every user re-implements the loop); offset pagination (rejected — our API is cursor-based).

**Consequences:** ergonomic iteration; one `CursorPage` class reused across resources (DRY).

### D7 — Reuse the monorepo stack; build to `dist/` (ESM) for external consumers

**Decision:** Place the SDK at `packages/sdk`; test with vitest; build with `tsc` to `dist/` (ESM + `.d.ts`); zero runtime deps. Unlike `core`/`api` (which export raw `.ts` for internal use), the SDK ships compiled output because it is externally consumed.

**Rationale:** consistency with `packages/api`/`packages/core` tooling (blueprint § D7); inngest-js shows vitest+strict-TS is a complete SDK toolchain (`inngest-js/packages/inngest/package.json:16`). A published SDK must ship JS+d.ts (raw-`.ts` exports only work inside the workspace).

**Alternatives considered:** raw-`.ts` exports like core/api (rejected — not consumable by external JS users); dual ESM+CJS build (deferred — YAGNI; ESM-first like inngest-js); tsup/SWC bundler (rejected — our packages compile with tsc).

**Consequences:** the SDK rides existing CI lanes; one extra `build` script; CJS dual-build deferred to a publish slice.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Manual API↔SDK drift — a new `/v1` route may ship without an SDK method (D1 trade-off) | Medium | T4.1 contract test fails CI when the SDK route manifest misses a non-exempt spec path | SDK maintainer |
| `import type` from `@usetheo/rag` could accidentally become a runtime import, adding a dep | Medium | lint rule + `dependencies: {}` assertion in T1.1 test; build emits no `require('@usetheo/rag')` | SDK maintainer |
| Retry on non-idempotent POSTs could double-execute a side effect | Medium | Default retry only GET + 202-async ingest POSTs; document the boundary; `maxRetries:0` opt-out (D4) | SDK maintainer |
| SSE abort might leak an open HTTP body if not closed on break | Medium | T3.1 cancellation-propagation test asserts the reader is released + AbortController fires (D5) | SDK maintainer |
| `dist/` build adds a publish step core/api don't have (D7) | Low | Single `tsc -p tsconfig.build.json` script; covered by Global DoD typecheck | SDK maintainer |

## Unresolved Questions

- Q1 — Should the SDK runtime-validate responses with Zod (extra safety) or trust the server + TS types (zero runtime dep)? **Resolved at plan time:** trust + types (D2/D7 zero-dep stance; reference SDKs do not runtime-validate). Revisit only if response drift bites.
- Q2 — Does the contract test boot the real API (devDep on `@usetheo/rag-api`) or assert against a committed `openapi.json` snapshot? **Resolved:** boot via `createApp` devDep (T4.1) — the live spec is the source of truth, a snapshot would itself drift.
- Q3 — CJS consumers? Deferred (D7 — ESM-first); revisit in a publish slice if a CJS consumer appears.

## Dependencies

This plan adds **zero new runtime dependencies** (D2/D7 — the SDK relies on the built-in `fetch`/`ReadableStream`/`AbortController` Web Platform primitives, like openai-node and stripe-node). The package's `dependencies` field is `{}` (asserted by a test in T1.1). All build/test deps already exist in the monorepo at pinned versions — no new external package, no new CVE surface.

| Package | Version | Scope | Rule 9 justification (why not hand-roll / why this lib) |
|---|---|---|---|
| `typescript` | `5.x` (monorepo-pinned, matches `packages/api`) | dev | Industry-standard compiler; already the project's build tool |
| `vitest` | `^4.0.0` (same as `packages/api`) | dev | Existing project test runner; reuse beats introducing jest |
| `@types/node` | monorepo-pinned | dev | Node type defs; already present |
| `@usetheo/rag` | `workspace:*` | dev (type-only) | First-party contract types; `import type` only → erased at build, no runtime edge |
| `@usetheo/rag-api` | `workspace:*` | dev (test-only) | First-party; T4.1 contract test boots `createApp` to fetch the live OpenAPI spec |

No runtime dependency → `/deps-audit` CVE scan surface for this package is empty; the only CVE exposure is transitively via the already-audited monorepo devDeps. New external runtime deps in future SDK slices MUST re-run `/deps-audit`.

## Dependency Graph

```
Phase 1 (core: scaffold + errors + client + retry)
   │
   ├──▶ Phase 2 (resources + pagination)   ──┐
   │                                          │
   └──▶ Phase 3 (streaming)                 ──┤
                                              ▼
                                     Phase 4 (contract test + integration validation)
```

Phase 1 is the blocker for everything. Phases 2 and 3 can proceed in parallel after Phase 1 (different files). Phase 4 requires 2 + 3 complete (it asserts the full route map).

---

## Phase 1: Core — scaffold, errors, client, retry

**Objective:** stand up the package and the HTTP core (transport seam, auth, typed errors, retry) that every resource builds on.

### T1.1 — Scaffold `packages/sdk` (manifest, tsconfig, vitest, barrel)

#### Objective
Create the package skeleton: `package.json` (zero runtime deps), `tsconfig.json` + `tsconfig.build.json`, `vitest.config.ts`, and an `index.ts` barrel exporting a constructible `RagClient` stub.

#### Why this step (action + reasoning)
1. **What this step does** — adds `packages/sdk` with manifest + build/test config + a minimal `RagClient` class that stores `{apiKey, baseURL, fetch}`.
2. **Why it is necessary now** — every other task imports from this package; without the scaffold + zero-dep manifest assertion (D7, Drawback "import type drift"), later tasks have nowhere to land and the zero-dep invariant is unguarded.

#### Evidence
`packages/api/package.json` scripts (`"test": "vitest run ..."`, `"typecheck": "tsc --noEmit"`) — the conventions to mirror. `pnpm-workspace.yaml` already globs `packages/*` (verified — no edit). blueprint § D7.

#### Files to edit
```
packages/sdk/package.json — NEW: name @usetheo/rag-sdk, type module, deps {}, scripts test/typecheck/build
packages/sdk/tsconfig.json — NEW: strict NodeNext typecheck config
packages/sdk/tsconfig.build.json — NEW: emit dist/ (ESM + d.ts)
packages/sdk/vitest.config.ts — NEW: discover src+tests
packages/sdk/src/index.ts — NEW: barrel exporting RagClient
packages/sdk/src/client.ts — NEW: minimal RagClient {apiKey, baseURL, fetch} stub
packages/sdk/src/client.test.ts — RED test added first
```

#### Deep file dependency analysis
- All NEW. `package.json` declares `@usetheo/rag` under `devDependencies` (type-only) — verified type imports are erased so runtime `dependencies` stays `{}`. `index.ts` re-exports from `client.ts`. No downstream callers yet.

#### Deep Dives
- `package.json`: `"dependencies": {}`, `"devDependencies": { "@usetheo/rag": "workspace:*", "vitest": "^4.0.0", "typescript": "...", "@types/node": "..." }`, scripts `typecheck`/`test`/`build`.
- Invariant: `dependencies` MUST stay `{}` (Drawback row). Edge case: a stray value import from `@usetheo/rag` would break this — the test asserts the object is empty.

#### Pseudo-code / Signatures
```pseudocode
class RagClient
  constructor(opts: { apiKey: string; baseURL?: string; fetch?: FetchLike; maxRetries?: number })
    this.apiKey = opts.apiKey
    this.baseURL = (opts.baseURL ?? DEFAULT_BASE_URL).replace(/\/$/, '')
    this.fetch = opts.fetch ?? globalThis.fetch
# EC-1 INVARIANT: baseURL is the ORIGIN/host root WITHOUT a version segment.
# Route paths (routes.ts) carry the `/v1` prefix. Joining baseURL + path must NOT
# double the version (e.g. baseURL 'http://h' + '/v1/x' = 'http://h/v1/x', never '/v1/v1/x').
# DEFAULT_BASE_URL is the host root (no trailing '/v1').
# Example
input:  new RagClient({ apiKey: 'sk-x', baseURL: 'http://h/' })
output: client.baseURL === 'http://h'   // trailing slash trimmed; request('/v1/x') → http://h/v1/x
```

#### Tasks
1. Create `package.json` with zero runtime deps + scripts.
2. Create `tsconfig.json` + `tsconfig.build.json` + `vitest.config.ts`.
3. Create `RagClient` stub storing `{apiKey, baseURL, fetch}` with trailing-slash normalization.
4. Export `RagClient` from `index.ts`.

#### TDD
```
RED:     test_client_constructs_with_apikey_and_baseurl() — new RagClient({apiKey,baseURL}) exposes normalized baseURL
RED:     test_baseurl_is_host_root_no_double_v1() — (EC-1) baseURL 'http://h' + route '/v1/x' joins to 'http://h/v1/x' (never '/v1/v1/x')
RED:     test_client_defaults_fetch_to_global() — when no fetch injected, client.fetch === globalThis.fetch
RED:     test_package_has_zero_runtime_dependencies() — JSON.parse(package.json).dependencies deep-equals {}
GREEN:   Implement the scaffold + stub
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] `new RagClient({apiKey,baseURL})` constructs; trailing slash trimmed
- [ ] `package.json` `dependencies` is `{}`
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-sdk lint` zero warnings on changed files
- [ ] Pass: size — `wc -l packages/sdk/src/client.ts packages/sdk/src/index.ts` each ≤ 500 lines (`rules/architecture.md`)
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-sdk typecheck` zero errors

#### DoD
- [ ] All tasks completed and validated
- [ ] `pnpm --filter @usetheo/rag-sdk test` green
- [ ] `pnpm --filter @usetheo/rag-sdk typecheck` zero errors
- [ ] `pnpm --filter @usetheo/rag-sdk lint` zero warnings
- [ ] File-size budget respected

### T1.2 — Error hierarchy + status→class factory

#### Objective
Implement `RagError`/`RagAPIError` + status subclasses + `RagConnectionError`/`RagUserAbortError`, and a `errorFromResponse(status, body, headers)` factory.

#### Why this step (action + reasoning)
1. **What this step does** — defines the error classes and the factory mapping status → subclass.
2. **Why it is necessary now** — the client's `request()` (T1.3) throws these on non-2xx; retry (T1.4) keys off `RateLimitError`/`InternalServerError` + `Retry-After`. Errors must exist before the chokepoint that throws them (D3).

#### Evidence
blueprint § D3 + § Q2 (`openai-node/src/core/error.ts:129` status subclasses). rc.31 status map (`packages/api/src/server/app.ts` global error handler). Unbreakable Rule 8.

#### Files to edit
```
packages/sdk/src/errors.ts — NEW: error classes + errorFromResponse factory
packages/sdk/src/errors.test.ts — RED tests first
packages/sdk/src/index.ts — export error classes
```

#### Deep file dependency analysis
- `errors.ts` NEW; no deps beyond `Error`. `index.ts` (from T1.1) gains error exports. Downstream: `client.ts` (T1.3) imports `errorFromResponse`; `retry.ts` (T1.4) imports `RateLimitError`/`InternalServerError`.

#### Deep Dives
- Class tree: `RagError extends Error` → `RagAPIError extends RagError` (fields `status`, `headers`, `error`, `requestId`) → 8 status subclasses. Connection: `RagConnectionError`/`RagConnectionTimeoutError`/`RagUserAbortError extends RagError`.
- Factory mapping: 400→`BadRequestError`, 401→`AuthenticationError`, 403→`PermissionDeniedError`, 404→`NotFoundError`, 409→`ConflictError`, 422→`UnprocessableEntityError`, 429→`RateLimitError`, ≥500→`InternalServerError`, else→`RagAPIError`.
- Invariant: every subclass sets `name` + is `instanceof RagAPIError`. Edge case: unknown status (e.g. 418) → base `RagAPIError`.

#### Pseudo-code / Signatures
```pseudocode
function errorFromResponse(status, body, headers): RagAPIError
  switch true:
    status === 400 -> new BadRequestError(...)
    status === 429 -> new RateLimitError(...)   // carries Retry-After
    status >= 500  -> new InternalServerError(...)
    ...
    default        -> new RagAPIError(...)
# Example
input:  errorFromResponse(404, {error:'not_found'}, Headers)
output: instanceof NotFoundError && err.status === 404
```

#### Tasks
1. Define `RagError` + `RagAPIError` base with fields.
2. Define the 8 status subclasses + 3 connection/abort classes.
3. Implement `errorFromResponse`.
4. Export all from `index.ts`.

#### TDD
```
RED:     test_factory_maps_each_status_to_its_subclass() — 400/401/403/404/409/422/429/500 → correct class
RED:     test_unknown_status_falls_back_to_base_apierror() — 418 → RagAPIError
RED:     test_all_subclasses_are_instanceof_ragapierror() — instanceof chain holds
RED:     test_ratelimit_error_exposes_retry_after() — RateLimitError carries the Retry-After header value
GREEN:   Implement errors.ts
REFACTOR: extract a status→ctor lookup table if the switch grows
VERIFY:  pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] Every status in the rc.31 map resolves to the correct subclass
- [ ] Unknown status → base `RagAPIError`
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag-sdk test -- --coverage` ≥ 90% on `errors.ts` (factory path 100%)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-sdk lint` zero warnings on changed files
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-sdk typecheck` zero errors
- [ ] Pass: size — `wc -l packages/sdk/src/errors.ts` ≤ 500 lines (`rules/architecture.md`)

#### DoD
- [ ] `pnpm --filter @usetheo/rag-sdk test` green
- [ ] typecheck + lint clean; file ≤ 500 lines

### T1.3 — Client core: transport seam, auth, `request()`

#### Objective
Implement the private `request<T>(method, path, opts)` chokepoint: build the `Request` (URL join, Bearer header, JSON body, query), call the injected `fetch`, parse JSON, throw `errorFromResponse` on non-2xx, wrap network failures as `RagConnectionError`.

#### Why this step (action + reasoning)
1. **What this step does** — the single HTTP path every resource method calls.
2. **Why it is necessary now** — resources (Phase 2) and streaming (Phase 3) all delegate here; auth + error mapping must exist before any resource (D2, D3).

#### Evidence
blueprint § Q1 (`openai-node/src/client.ts:563` Bearer, `:664` verbs) + § D2. `architecture.md § 2` (DIP).

#### Files to edit
```
packages/sdk/src/client.ts — add request() + get/post/patch/delete helpers + FetchLike type
packages/sdk/src/client.test.ts — RED tests for request building + error throwing
```

#### Deep file dependency analysis
- `client.ts` (from T1.1) gains `request()` + verb helpers; imports `errorFromResponse` (T1.2). Downstream: every resource (Phase 2) + streaming (Phase 3) call `client.request`/`client.get`/etc.

#### Deep Dives
- `request()`: builds `URL` from `baseURL + path`, sets `Authorization: Bearer ${apiKey}`, `Accept: application/json`; serializes query params; on `res.ok` parses JSON → `T`; else reads body + throws `errorFromResponse`; on `fetch` throw → `RagConnectionError` (or `RagConnectionTimeoutError` on AbortError-from-timeout).
- **EC-2 body handling**: when `body instanceof FormData` (the `POST /v1/documents` multipart file-upload path), do NOT `JSON.stringify` and do NOT set `Content-Type` (let `fetch` set the multipart boundary). Otherwise `JSON.stringify(body)` + `Content-Type: application/json`.
- **EC-4 query serialization**: skip params whose value is `undefined`/`null` (no `?limit=undefined`); scalars stringified; arrays encoded as repeated params (only if a route needs it — none do today, but the helper is array-safe).
- Invariant: `request()` is the ONLY place that calls `this.fetch` for unary calls (streaming has its own path in T3.1). Edge cases: empty body (204), non-JSON error body (`safeJson` swallows the parse error), FormData multipart body, missing `Authorization` when apiKey empty (allow empty for unauthenticated `/v1/healthz`).

#### Pseudo-code / Signatures
```pseudocode
async request<T>(method, path, opts?): Promise<T>
  url = new URL(this.baseURL + path); applyQuery(url, opts?.query)
  headers = { Authorization: `Bearer ${apiKey}`, Accept: 'application/json', ...opts?.headers }
  body = opts?.body ? JSON.stringify(opts.body) : undefined
  try: res = await this.fetch(url, { method, headers, body, signal })
  catch e: throw isAbort(e) ? RagUserAbortError : RagConnectionError(e)
  if !res.ok: throw errorFromResponse(res.status, await safeJson(res), res.headers)
  return res.status === 204 ? undefined : await res.json()
# Example
input:  client.get('/v1/collections/abc')   // fake fetch returns 200 {id:'abc'}
output: { id: 'abc' }  AND  request had header Authorization: Bearer sk-x
```

#### Tasks
1. Add `FetchLike` type + `request()` core.
2. Add `get/post/patch/delete` thin helpers.
3. Map non-2xx → `errorFromResponse`; network throw → `RagConnectionError`.
4. Handle 204/empty body.

#### TDD
```
RED:     test_request_injects_bearer_auth_header() — built Request has Authorization: Bearer sk-x
RED:     test_request_joins_baseurl_and_path_and_query() — URL = baseURL + path + ?query
RED:     test_request_parses_json_on_2xx() — returns parsed body
RED:     test_request_throws_typed_error_on_404() — injected fetch 404 → NotFoundError
RED:     test_request_wraps_network_failure_as_connection_error() — fetch throws → RagConnectionError
RED:     test_request_omits_undefined_query_params() — (EC-4) {query:{limit:undefined,cursor:'c'}} → '?cursor=c' only
RED:     test_request_sends_formdata_without_json_content_type() — (EC-2) FormData body → no JSON.stringify, no manual Content-Type
GREEN:   Implement request() + helpers
REFACTOR: extract header/query builders if request() exceeds ~40 lines
VERIFY:  pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests
(none — single-threaded). AbortController cancellation for unary calls is exercised in T1.4/T3.1.

#### Acceptance Criteria
- [ ] Bearer header present; URL+query correct; 2xx parsed; non-2xx typed; network → `RagConnectionError`
- [ ] Tests use an injected fake `fetch` (no network, no nock) per D2
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag-sdk test -- --coverage` ≥ 90% on `client.ts` (error + happy paths)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-sdk lint` zero warnings on changed files
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-sdk typecheck` zero errors
- [ ] Pass: size — `wc -l packages/sdk/src/client.ts` ≤ 500 lines (`rules/architecture.md`)

#### DoD
- [ ] `pnpm --filter @usetheo/rag-sdk test` green; typecheck + lint clean; file ≤ 500 lines

### T1.4 — Retry policy: backoff + jitter + `Retry-After`

#### Objective
Wrap `request()` with retry: retry on 429/5xx/connection error, exponential backoff `min(base·2^n, cap)` × jitter, honor `Retry-After`, stop after `maxRetries` (default 2), never retry 4xx (except 429). Inject `sleep`/`random` for determinism.

#### Why this step (action + reasoning)
1. **What this step does** — adds resilience around the transport chokepoint.
2. **Why it is necessary now** — our API emits `Retry-After` on transient 503 (rc.31); without honoring it the SDK hammers the server. Retry must wrap `request()` (T1.3) before resources rely on it (D4).

#### Evidence
blueprint § D4 + § Q2 (`openai-node/src/client.ts:1040` backoff, `stripe-node/src/RequestSender.ts:316`). rc.31 `Retry-After` on 503. Unbreakable Rule 8.

#### Files to edit
```
packages/sdk/src/retry.ts — NEW: shouldRetry() + computeDelay() + withRetry() wrapper
packages/sdk/src/retry.test.ts — RED tests first
packages/sdk/src/client.ts — route request() through withRetry() using injectable sleep/random
```

#### Deep file dependency analysis
- `retry.ts` NEW; imports `RateLimitError`/`InternalServerError`/`RagConnectionError` (T1.2). `client.ts` (T1.3) wraps `request()` with `withRetry`. Downstream: all resources inherit retry transparently.

#### Deep Dives
- `shouldRetry(error, attempt, maxRetries)`: false if attempt ≥ maxRetries; true if `RagConnectionError` OR status 429 OR status ≥ 500; false for other 4xx.
- `computeDelay(attempt, retryAfterHeader, random)`: if `Retry-After` present → parse (seconds or HTTP-date), cap at 60s; else `min(0.5·2^attempt, 8) × (1 − random()·0.25)` seconds.
- Idempotency (Drawback): default retry only safe verbs (GET + 202-async ingest POST). Pass an `idempotent` flag per call; default true for GET.
- Invariant: total attempts = maxRetries + 1. Edge cases: `Retry-After: 0`, malformed `Retry-After` (ignore → fall back to backoff).

#### Pseudo-code / Signatures
```pseudocode
async withRetry(fn, { maxRetries, sleep, random }): Promise<T>
  for attempt in 0..maxRetries:
    try: return await fn()
    catch e:
      if !shouldRetry(e, attempt, maxRetries): throw e
      await sleep(computeDelay(attempt, e.headers?.['retry-after'], random))
  // unreachable: last attempt either returns or throws
# Example
input:  fn throws RateLimitError(retry-after=1) then resolves; maxRetries=2
output: resolves after exactly 1 sleep of ~1s (Retry-After honored)
```

#### Tasks
1. Implement `shouldRetry` + `computeDelay`.
2. Implement `withRetry(fn, opts)` with injected `sleep`/`random`.
3. Route `client.request()` through `withRetry`; default `maxRetries=2`.
4. Gate non-idempotent verbs out of retry by default.

#### TDD
```
RED:     test_retries_429_then_succeeds() — one 429 then 200 → resolves, 1 retry
RED:     test_retries_503_up_to_maxretries_then_throws() — persistent 503 → InternalServerError after maxRetries+1 attempts
RED:     test_does_not_retry_400() — 400 → throws immediately, 0 retries
RED:     test_honors_retry_after_header() — Retry-After:2 → delay ≈ 2s (via injected sleep spy)
RED:     test_backoff_grows_exponentially_with_jitter() — delays increase; jitter within 25% (injected random)
RED:     test_non_idempotent_post_does_not_retry() — (EC-5) a 503 on POST /v1/retrievals throws immediately (idempotent flag false → 0 retries)
GREEN:   Implement retry.ts + wire into client
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests
Async-timer posture: retry uses awaited sleeps, not shared mutable state across tasks. The deterministic test injects a synchronous fake `sleep` (records delays, resolves immediately) and a seeded `random` — no real timers, no interleaving. Cancellation propagation: a retry loop given an already-aborted signal throws RagUserAbortError without sleeping (asserted). No shared state between concurrent client calls (each call has its own attempt counter) — no race surface beyond per-call locals.

#### Acceptance Criteria
- [ ] Retries 429/5xx/connection; never 400; stops at maxRetries; honors `Retry-After` (cap 60s)
- [ ] Delays deterministic under injected `sleep`/`random`
- [ ] Aborted signal short-circuits without sleeping
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag-sdk test -- --coverage` ≥ 90% on `retry.ts` (all branches)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-sdk lint` zero warnings on changed files
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-sdk typecheck` zero errors
- [ ] Pass: size — `wc -l packages/sdk/src/retry.ts` ≤ 500 lines (`rules/architecture.md`)

#### DoD
- [ ] `pnpm --filter @usetheo/rag-sdk test` green; typecheck + lint clean; file ≤ 500 lines

---

## Phase 2: Resources + pagination

**Objective:** expose the 9 typed resource namespaces covering all 39 routes, plus cursor auto-pagination for list endpoints.

### T2.1 — `CursorPage<T>` auto-pagination

#### Objective
Implement `CursorPage<T>` implementing `AsyncIterable<T>`: holds `data`/`has_more`/`next`, and `Symbol.asyncIterator` auto-fetches subsequent pages via a bound fetcher until `has_more` is false.

#### Why this step (action + reasoning)
1. **What this step does** — the reusable pagination primitive list resources return.
2. **Why it is necessary now** — list methods in T2.2 return `CursorPage`; the primitive must exist first (D6).

#### Evidence
blueprint § D6 + § Q3 (`openai-node/src/core/pagination.ts:157`). Our list endpoints are cursor-paginated (`packages/api/src/server/handlers/chunks.ts`).

#### Files to edit
```
packages/sdk/src/pagination.ts — NEW: CursorPage<T> + PagePromise helper
packages/sdk/src/pagination.test.ts — RED tests first
packages/sdk/src/index.ts — export CursorPage type
```

#### Deep file dependency analysis
- `pagination.ts` NEW; depends on the client's `request()` indirectly via a passed `fetchNextPage` thunk (no direct client import — keeps it pure/testable). Downstream: every list method in T2.2.

#### Deep Dives
- `CursorPage<T>` fields: `data: T[]`, `has_more: boolean`, `next: string | null`, plus a private `getNextPage()` thunk. `[Symbol.asyncIterator]()` yields each item of `data`, then if `has_more` awaits `getNextPage()` and continues.
- Invariant: termination when `has_more === false` OR `next == null`. Edge cases: empty `data` with `has_more=false` (yields nothing), single page.

#### Pseudo-code / Signatures
```pseudocode
class CursorPage<T> implements AsyncIterable<T>
  async *[Symbol.asyncIterator]():
    let page = this
    while true:
      for item in page.data: yield item
      if !page.has_more or !page.next: return
      page = await page.getNextPage()
# Example
input:  page1{data:[a,b],has_more:true,next:'c'} → page2{data:[c],has_more:false}
output: for await yields a, b, c  (2 fetches total)
```

#### Tasks
1. Implement `CursorPage<T>` with the async iterator.
2. Implement a `getNextPage` thunk wiring (cursor → next request).
3. Export the type.

#### TDD
```
RED:     test_iterates_single_page() — has_more:false yields all data once, 0 extra fetches
RED:     test_auto_fetches_subsequent_pages() — has_more chain yields across pages in order
RED:     test_stops_when_has_more_false() — terminates; no infinite loop
RED:     test_empty_page_yields_nothing() — data:[] has_more:false → zero items
GREEN:   Implement pagination.ts
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests
(none — single-threaded). Sequential await of next page, no shared state.

#### Acceptance Criteria
- [ ] `for await` yields all items across pages in order; terminates on `has_more:false`
- [ ] No extra fetch on a single page
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag-sdk test -- --coverage` ≥ 90% on `pagination.ts`
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-sdk lint` zero warnings on changed files
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-sdk typecheck` zero errors
- [ ] Pass: size — `wc -l packages/sdk/src/pagination.ts` ≤ 500 lines (`rules/architecture.md`)

#### DoD
- [ ] `pnpm --filter @usetheo/rag-sdk test` green; typecheck + lint clean; file ≤ 500 lines

### T2.2 — Resource namespaces (9) + route manifest

#### Objective
Implement the `APIResource` base + 9 resource classes (collections, documents, chunks, elements, retrievals, webhooks, api_keys, members — and answers' non-stream methods) with typed methods covering all unary `/v1` routes, attached to `RagClient` as fields; plus `routes.ts` declaring the route manifest.

#### Why this step (action + reasoning)
1. **What this step does** — the ergonomic surface (`client.collections.create()`, `client.documents.list()`, …) over `request()`/`CursorPage`.
2. **Why it is necessary now** — this is the SDK's reason to exist; it composes T1.3 (`request`) + T2.1 (`CursorPage`). The route manifest (`routes.ts`) is what T4.1 reconciles against the spec (D1 drift mitigation).

#### Evidence
blueprint § Q1 (resource composition, `openai-node/src/resources/chat/chat.ts:53`; `stripe-node/src/StripeResource.ts:59`). Route list `packages/api/tests/contract/openapi.contract.test.ts:20` (`ALL_V1_ROUTES`).

#### Files to edit
```
packages/sdk/src/resource.ts — NEW: APIResource base (holds client back-ref)
packages/sdk/src/resources/collections.ts — NEW: CRUD
packages/sdk/src/resources/documents.ts — NEW: CRUD + raw/url/file + content
packages/sdk/src/resources/chunks.ts — NEW: read + list (CursorPage)
packages/sdk/src/resources/elements.ts — NEW: read + list (CursorPage)
packages/sdk/src/resources/retrievals.ts — NEW: create
packages/sdk/src/resources/answers.ts — NEW: create (sync; stream added in T3.1)
packages/sdk/src/resources/webhooks.ts — NEW: webhook_endpoints CRUD + deliveries list
packages/sdk/src/resources/api-keys.ts — NEW: create/list/delete
packages/sdk/src/resources/members.ts — NEW: list/add/update/remove
packages/sdk/src/routes.ts — NEW: route manifest [method, pathTemplate]
packages/sdk/src/client.ts — attach resource instances as fields
packages/sdk/src/resources/collections.test.ts — RED (representative CRUD)
packages/sdk/src/index.ts — export resource types
```

#### Deep file dependency analysis
- `resource.ts` NEW (back-ref to `RagClient`). Each resource imports `APIResource` + `import type` request/response types from `@usetheo/rag/contract/*`. `client.ts` (T1.3) gains fields `collections`, `documents`, … `routes.ts` enumerates every `[method, path]`. Downstream: T3.1 adds `stream()` to `answers.ts`; T4.1 imports `routes.ts`.

#### Deep Dives
- `APIResource` holds `protected client: RagClient`; resource methods call `this.client.get/post/...`.
- Method↔route mapping (representative): `collections.create(body)`→`POST /v1/collections`; `collections.list(query?)`→`GET /v1/collections` (CursorPage); `collections.retrieve(id)`→`GET /v1/collections/:id`; `.update(id,body)`→`PATCH`; `.del(id)`→`DELETE`. Same shape for documents (+ `raw`/`url`/`file` create variants + `content`), chunks/elements (read+list only), retrievals (`create`), answers (`create`), webhooks (endpoints CRUD + `deliveries.list`), api_keys (create/list/del), members (list/add/update/remove).
- Invariant: every route in `ALL_V1_ROUTES` (minus exempt `healthz`/`openapi.json`) has exactly one manifest entry + one method. Edge cases: path params interpolation, optional query.

#### Pseudo-code / Signatures
```pseudocode
class Collections extends APIResource
  create(body: CreateCollectionParams): Promise<Collection>
    return this.client.post('/v1/collections', { body })
  list(query?: ListQuery): CursorPage<Collection>
    return this.client.getPage('/v1/collections', query)
  retrieve(id): Promise<Collection> { return this.client.get(`/v1/collections/${id}`) }
# Example
input:  client.collections.create({ name: 'docs' })   // fake fetch 201 {id:'c1',name:'docs'}
output: { id: 'c1', name: 'docs' }  AND  POST /v1/collections body {name:'docs'}
```

#### Tasks
1. Implement `APIResource` base.
2. Implement the 9 resource classes with typed methods.
3. Implement `routes.ts` manifest.
4. Attach resource fields on `RagClient`; add `client.getPage()` helper returning `CursorPage`.

#### TDD
```
RED:     test_collections_create_posts_body() — client.collections.create({name}) → POST /v1/collections with body
RED:     test_collections_list_returns_cursorpage() — .list() yields a CursorPage iterating items
RED:     test_resource_methods_attached_to_client() — client.documents/.chunks/.answers/... are defined
RED:     test_route_manifest_has_no_duplicate_entries() — routes.ts entries are unique [method,path]
GREEN:   Implement resources + manifest + attachment
REFACTOR: extract shared CRUD shape if duplication crosses Rule-of-3
VERIFY:  pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests
(none — single-threaded). Resource methods are stateless delegations to request().

#### Acceptance Criteria
- [ ] All 9 resources attached; representative CRUD verb maps to correct method+path+body
- [ ] `routes.ts` has a unique entry per non-exempt `/v1` route
- [ ] List methods return `CursorPage`
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag-sdk test -- --coverage` ≥ 90% on resources (representative + manifest)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-sdk lint` zero warnings on changed files
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-sdk typecheck` zero errors
- [ ] Pass: size — `wc -l packages/sdk/src/resources/*.ts` each ≤ 500 lines (split a resource file if it exceeds, per `rules/architecture.md`)

#### DoD
- [ ] `pnpm --filter @usetheo/rag-sdk test` green; typecheck + lint clean; every file ≤ 500 lines

---

## Phase 3: Streaming

**Objective:** add SSE `answers.stream()` returning `AsyncIterable<AnswerDelta>` with abort support.

### T3.1 — SSE `Stream<AnswerDelta>` parser + `answers.stream()`

#### Objective
Implement an SSE parser that reads the streamed `Response` body, decodes `event:`/`data:` frames, yields typed `AnswerDelta` until `event: done`, throws `RagAPIError` on `event: error`, and stops cleanly on `AbortController.abort()` (releasing the reader).

#### Why this step (action + reasoning)
1. **What this step does** — bridges our `/v1/answers/stream` SSE to `for await (const delta of client.answers.stream(...))`.
2. **Why it is necessary now** — streaming is a headline SDK feature (D5); it needs the client transport (T1.3) and the answers resource (T2.2) in place; abort wiring is the riskiest piece (Drawback "SSE abort leak").

#### Evidence
blueprint § D5 + § Q3 (`openai-node/src/core/streaming.ts:34` `fromSSEResponse`, `:53` `[DONE]`). Our handler `packages/api/src/server/handlers/answers-stream.ts:143` emits `event: <delta.type>` frames; `AnswerDelta` type `packages/core/src/domain/pipeline/types.ts:98`.

#### Files to edit
```
packages/sdk/src/streaming.ts — NEW: Stream<T> + fromSSEResponse + line/SSE decoder
packages/sdk/src/streaming.test.ts — RED tests first
packages/sdk/src/resources/answers.ts — add stream(params, {signal?}) returning AsyncIterable<AnswerDelta>
packages/sdk/src/index.ts — export Stream type
```

#### Deep file dependency analysis
- `streaming.ts` NEW; consumes a `Response` body `ReadableStream`. `answers.ts` (T2.2) gains `stream()` calling `client.fetch` directly (text/event-stream, not JSON) + `Stream.fromSSEResponse`. Downstream: external users; T4.1 manifest includes `POST /v1/answers/stream`.

#### Deep Dives
- SSE decode: read `Uint8Array` chunks → decode UTF-8 → split on `\n` → accumulate `event:`/`data:` lines → on blank line, emit a `{event, data}` message. Map `event: delta|citations|done|error` to `AnswerDelta` (or throw on `error`). Terminate on `done`.
- **EC-3 pre-stream errors**: after `fetch` resolves, `if (!res.ok) throw errorFromResponse(res.status, await safeJson(res), res.headers)` BEFORE `getReader()` — a 401/422/429 on the stream endpoint returns a JSON error, not SSE, and must surface as the typed error (mirror `request()`'s non-2xx path).
- **EC-6 null body**: if `res.body == null` (200 with no stream), terminate iteration cleanly (yield nothing) — never call `.getReader()` on null.
- **EC-7 no mid-stream retry**: `stream()` does NOT wrap the read loop in `withRetry` — once SSE has started, deltas are already delivered and cannot be transparently replayed. Only the pre-200 connect surfaces a typed error (EC-3) the caller may retry by re-invoking `stream()`. The unary `request()` path keeps its retry (T1.4).
- Abort: pass `signal` to `fetch`; on abort, the body reader rejects/cancels → the async generator's `finally` calls `reader.releaseLock()` / `reader.cancel()` (no leaked body — Drawback mitigation). Surface as `RagUserAbortError` if the caller awaits after abort.
- Invariant: exactly one `done` terminates; `error` throws typed; partial frame across chunk boundary is buffered. Edge cases: chunk splits mid-frame, `data:` with leading space, empty stream, null body, pre-200 error.

#### Pseudo-code / Signatures
```pseudocode
async *streamSSE(res, signal): AsyncIterable<AnswerDelta>
  if (!res.ok) throw errorFromResponse(res.status, await safeJson(res), res.headers)  // EC-3
  if (res.body == null) return                                                        // EC-6
  reader = res.body.getReader(); buf = ''
  try:
    while true:
      { value, done } = await reader.read()
      if done: break
      buf += decode(value)
      for frame in splitFrames(buf):            // updates buf, leaves partial tail
        msg = parseSSE(frame)
        if msg.event === 'error': throw errorFromSSE(msg.data)
        if msg.event === 'done': yield JSON.parse(msg.data); return
        yield JSON.parse(msg.data)              // delta | citations
  finally:
    reader.releaseLock()                        // no leaked body on abort/break
# Example
input:  body frames: "event: delta\ndata: {\"type\":\"delta\",\"text\":\"hi\"}\n\n" then done
output: for await yields {type:'delta',text:'hi'} then {type:'done',...}
```

#### Tasks
1. Implement line + SSE frame decoder (chunk-boundary safe).
2. Implement `Stream.fromSSEResponse` yielding `AnswerDelta`.
3. Add `answers.stream(params,{signal?})` calling `fetch` with `Accept: text/event-stream`.
4. Wire abort → reader release in `finally`.

#### TDD
```
RED:     test_parses_delta_citations_done_sequence() — yields delta(s) → citations → done in order
RED:     test_throws_ragapierror_on_event_error() — event:error frame → throws RagAPIError with code
RED:     test_handles_frame_split_across_chunks() — a frame split over two reader chunks parses once
RED:     test_done_terminates_iteration() — nothing yielded after done
RED:     test_stream_throws_typed_error_on_pre_200_failure() — (EC-3) 401 on stream endpoint → AuthenticationError, body not read as SSE
RED:     test_stream_handles_null_body() — (EC-6) 200 with res.body null → iteration ends cleanly, no TypeError
GREEN:   Implement streaming.ts + answers.stream()
REFACTOR: extract the decoder if streaming.ts approaches 500 LoC
VERIFY:  pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests
Cancellation propagation (D5, Drawback "SSE abort leak"): a test aborts the AbortController mid-stream and asserts (a) iteration stops, (b) the body reader's releaseLock()/cancel() ran (spy on a fake ReadableStream reader), (c) awaiting the generator after abort surfaces RagUserAbortError — proving the cancel propagates from the parent signal to the child stream and no HTTP body is leaked. Uses a fake ReadableStream (no real network); deterministic, no timers. This is the only proof the abort invariant holds — a single happy-path read cannot catch a leaked reader.

#### Acceptance Criteria
- [ ] Parses delta/citations/done in order; `error` → `RagAPIError`; frame-split safe
- [ ] Abort stops iteration AND releases the reader (no leak); surfaces `RagUserAbortError`
- [ ] Pass: coverage — `pnpm --filter @usetheo/rag-sdk test -- --coverage` ≥ 90% on `streaming.ts` (critical abort path 100%)
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-sdk lint` zero warnings on changed files
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-sdk typecheck` zero errors
- [ ] Pass: size — `wc -l packages/sdk/src/streaming.ts` ≤ 500 lines (`rules/architecture.md`)

#### DoD
- [ ] `pnpm --filter @usetheo/rag-sdk test` green; typecheck + lint clean; file ≤ 500 lines

---

## Phase 4: Contract test + integration validation

**Objective:** prove the SDK covers the real API surface and the whole package passes the validation chain.

### T4.1 — OpenAPI contract test (route manifest ⟷ live spec)

#### Objective
Boot the API in-process (`createApp`, devDep on `@usetheo/rag-api`), fetch `GET /v1/openapi.json`, and assert every non-exempt spec path+method has a matching entry in the SDK's `routes.ts` manifest (and no manifest entry is absent from the spec).

#### Why this step (action + reasoning)
1. **What this step does** — the drift guard from D1: fails CI when the SDK and API diverge.
2. **Why it is necessary now** — D1 (hand-written) accepts manual sync; this test is the mitigation that makes that acceptable (Drawback "manual API↔SDK drift"). It also fulfills the Goal's measured metric.

#### Evidence
blueprint § D1 (drift mitigation) + Recommendation #8. Sibling shape `packages/api/tests/contract/openapi.contract.test.ts:20`. `createApp` in `packages/api/src/server/app.ts`.

#### Files to edit
```
packages/sdk/tests/contract/openapi-sdk.contract.test.ts — NEW: spec ⟷ manifest reconciliation
packages/sdk/package.json — add @usetheo/rag-api to devDependencies (test-only inward edge)
```

#### Deep file dependency analysis
- The contract test imports `createApp` (devDep) + `routes.ts` (T2.2). It runs the app's request handler against `/v1/openapi.json` (no network — Hono `app.request`). Downstream: CI.

#### Deep Dives
- Reconciliation: build `specRoutes = {method+path}` from `spec.paths` minus exempt (`/v1/healthz`, `/v1/openapi.json`); build `sdkRoutes` from `routes.ts`; assert `specRoutes ⊆ sdkRoutes` (every API route covered) and report any `sdkRoutes \ specRoutes` (manifest entries with no spec — stale). Normalize path params (`{id}` vs `:id`).
- Invariant: 100% of non-exempt spec paths covered. Edge case: path-param placeholder syntax mismatch (normalize both to `{param}`).

#### Pseudo-code / Signatures
```pseudocode
test('SDK covers 100% of non-exempt /v1 routes'):
  app = createApp({ ...test deps })
  spec = await (await app.request('/v1/openapi.json')).json()
  specRoutes = normalize(spec.paths) - EXEMPT
  missing = specRoutes.filter(r => !manifestHas(routes, r))
  expect(missing).toEqual([])
# Example
output: missing == []  → every API route has an SDK method
```

#### Tasks
1. Add `@usetheo/rag-api` devDep.
2. Boot `createApp`, fetch the spec via `app.request`.
3. Normalize + reconcile spec vs manifest; assert full coverage; report stale entries.

#### TDD
```
RED:     test_sdk_covers_all_nonexempt_v1_routes() — specRoutes ⊆ sdkRoutes (missing == [])
RED:     test_no_stale_manifest_entries() — sdkRoutes \ specRoutes == [] (every method maps to a real route)
GREEN:   Implement the contract test + fill any manifest gap surfaced
REFACTOR: None expected
VERIFY:  pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests
(none — single-threaded). In-process app.request, no real network.

#### Acceptance Criteria
- [ ] Every non-exempt `/v1` spec path+method is covered by an SDK method
- [ ] No stale manifest entries
- [ ] Pass: lint — `pnpm --filter @usetheo/rag-sdk lint` zero warnings on changed files
- [ ] Pass: typecheck — `pnpm --filter @usetheo/rag-sdk typecheck` zero errors

#### DoD
- [ ] `pnpm --filter @usetheo/rag-sdk test` green; typecheck + lint clean

### T4.2 — CHANGELOG + package wiring

#### Objective
Add the `[Unreleased] § Added` CHANGELOG entry and confirm the package participates in the root `pnpm -r` test/typecheck/lint lanes.

#### Why this step (action + reasoning)
1. **What this step does** — documents the new package (Unbreakable Rule 6) and confirms CI lanes pick it up.
2. **Why it is necessary now** — Rule 6: if it's not in the changelog, it didn't happen; the package must ride existing lanes (D7).

#### Evidence
Unbreakable Rule 6 (CHANGELOG). Root `package.json` scripts (`test`, `typecheck`, `lint` run `pnpm -r`).

#### Files to edit
```
CHANGELOG.md — [Unreleased] § Added entry for @usetheo/rag-sdk
```

#### Deep file dependency analysis
- `CHANGELOG.md` edit only. `pnpm-workspace.yaml` already globs `packages/*` (verified in Baseline) — the new package is auto-included in `pnpm -r` lanes; no root edit needed.

#### Deep Dives
- Entry written for the consumer (per Rule 6): what the SDK gives a developer, not internal mechanics.

#### Tasks
1. Add the CHANGELOG entry.
2. Verify `pnpm -r typecheck` + `pnpm -r test` include the new package.

#### TDD
```
RED:     (doc/config task — no unit test) verification is the integration chain in the Final Phase
GREEN:   Add CHANGELOG entry; run pnpm -r typecheck to confirm inclusion
REFACTOR: None expected
VERIFY:  pnpm -r typecheck && pnpm --filter @usetheo/rag-sdk test
```

#### Concurrency tests

(none — single-threaded)

#### Acceptance Criteria
- [ ] `CHANGELOG.md` `[Unreleased] § Added` has a consumer-facing entry
- [ ] `pnpm -r typecheck` includes `@usetheo/rag-sdk`

#### DoD
- [ ] CHANGELOG updated; `pnpm -r typecheck` green

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | Package scaffold builds in monorepo (Sub-goal 1) | T1.1, T4.2 | New `packages/sdk` with manifest/tsconfig/vitest; rides `pnpm -r` lanes |
| 2 | Client core: transport seam + auth + baseURL (Sub-goal 2) | T1.1, T1.3 | `RagClient` + injectable `fetch` + `request()` chokepoint |
| 3 | Error hierarchy + status→class factory (Sub-goal 3) | T1.2 | `RagError` tree + `errorFromResponse` matching rc.31 |
| 4 | Retry backoff+jitter honoring Retry-After (Sub-goal 4) | T1.4 | `withRetry` wrapping `request()` |
| 5 | 9 resource namespaces cover 39 routes (Sub-goal 5) | T2.2 | `APIResource` + 9 resources + `routes.ts` manifest |
| 6 | `answers.stream()` AsyncIterable<AnswerDelta> + abort (Sub-goal 6) | T3.1 | SSE `Stream` parser + cancellation propagation |
| 7 | CursorPage auto-pagination (Sub-goal 7) | T2.1, T2.2 | `CursorPage<T>` returned by list methods |
| 8 | Contract test vs openapi.json (Sub-goal 8 / Goal metric) | T4.1 | manifest ⟷ live spec reconciliation, 100% coverage |
| 9 | Zero runtime deps invariant (D2/D7) | T1.1 | `dependencies:{}` asserted by test; type-only imports |
| 10 | CHANGELOG (Unbreakable Rule 6) | T4.2 | `[Unreleased] § Added` entry |

**Coverage: 10/10 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed
- [ ] All tests passing — `pnpm --filter @usetheo/rag-sdk test` green
- [ ] Zero type errors — `pnpm --filter @usetheo/rag-sdk typecheck` (and `pnpm -r typecheck`)
- [ ] Zero lint warnings — `pnpm --filter @usetheo/rag-sdk lint`
- [ ] File-size budget respected (every file ≤ 500 lines per `rules/architecture.md`)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Unbreakable Rule 6)
- [ ] Backward compatibility preserved across public API (new package — no existing API broken; `pnpm -r test` green)
- [ ] Plan-specific: zero runtime dependencies (`dependencies:{}`); contract test asserts 100% non-exempt route coverage; SSE abort releases the reader
- [ ] **Runtime-metric proof** — the Goal metric (contract test green asserting 100% route coverage) is observed in `pnpm --filter @usetheo/rag-sdk test`, not just compiled
- [ ] **Plan archived** — after `/review` READY_TO_MERGE AND PR merged, move this plan to `knowledge-base/plans/completed/`

## Failure scenarios (when I/O external)

The SDK is an HTTP client — external I/O is its entire job. Scenarios:

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| `/v1` API (HTTP) | 429 rate-limit with `Retry-After` | injected fake `fetch` returns 429 + `Retry-After:1` then 200 | retry once after honoring `Retry-After`; resolve (T1.4) |
| `/v1` API (HTTP) | 5xx burst (persistent 503) | injected fake `fetch` returns 503 ×(maxRetries+1) | retry with backoff up to `maxRetries`, then throw `InternalServerError` (T1.4) |
| `/v1` API (HTTP) | connection reset / network throw | injected fake `fetch` rejects with a network error | wrap as `RagConnectionError`; retried if idempotent (T1.3, T1.4) |
| `/v1` API (HTTP) | malformed / non-JSON error body | injected fake `fetch` returns 400 with non-JSON body | throw `BadRequestError` without crashing on parse (T1.3) |
| `/v1/answers/stream` (SSE) | client aborts mid-stream | `AbortController.abort()` during iteration over a fake stream | iteration stops, reader released (no leak), `RagUserAbortError` on await (T3.1) |
| `/v1/answers/stream` (SSE) | server emits `event: error` after 200 | fake stream yields an `event: error` frame | throw `RagAPIError` with the error code (T3.1) |

## Final Phase: Integration Validation (MANDATORY)

> Runs after all phases. The plan is NOT done until this chain passes.

**Objective:** validate the package works as a whole — types, tests, lint, contract coverage, failure scenarios.

### Execution

```
pnpm --filter @usetheo/rag-sdk test            # unit + contract tests (incl. failure-scenario tests)
pnpm --filter @usetheo/rag-sdk test -- --coverage   # coverage ≥ 90% on changed files
pnpm --filter @usetheo/rag-sdk typecheck       # zero type errors
pnpm --filter @usetheo/rag-sdk lint            # zero lint warnings
pnpm --filter @usetheo/rag-sdk build           # dist/ emits (ESM + d.ts) — D7
pnpm -r typecheck                              # monorepo-wide: SDK included, nothing else broke
```

### Acceptance Criteria

- [ ] All test suites green (unit + contract)
- [ ] Coverage ≥ 90% on changed files (critical paths — error factory, retry branches, SSE abort — 100%)
- [ ] Zero type errors (package + `pnpm -r`)
- [ ] Zero lint warnings
- [ ] `build` emits `dist/` with `.d.ts`
- [ ] Runtime-metric proof — contract test asserts 100% non-exempt route coverage (Goal metric observed)
- [ ] Failure scenarios green — every row of `## Failure scenarios` exercised and the expected behavior observed

### If Validation Fails

1. Identify plan-caused failures vs pre-existing.
2. Fix all plan-caused failures before declaring complete.
3. Re-run the chain.
4. Pre-existing issues logged in the PR description, not blocking.
