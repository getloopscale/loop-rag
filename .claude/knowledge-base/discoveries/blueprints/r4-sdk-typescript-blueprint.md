# Blueprint: TypeScript REST SDK design for `@usetheo/rag-sdk`

> **Version 1.0** — Synthesizes the client architecture of three mature TypeScript SDKs — **openai-node** (Stainless codegen; the closest analog, ships the same SSE shape as our `/v1/answers/stream`), **stripe-node** (codegen-from-OpenAPI; gold-standard resource namespaces + cursor auto-pagination), and **inngest-js** (hand-written; biome+vitest tooling datapoint) — into concrete decisions for building `@usetheo/rag-sdk` over our 39 stable `/v1` routes. Headline findings: both REST SDKs ship **zero runtime dependencies** (built-in `fetch`), model errors as a **status-code → subclass tree**, retry **429/5xx with exponential backoff + jitter honoring `Retry-After`**, and openai-node's **SSE `Stream` + `[DONE]` sentinel** maps 1:1 onto our streaming endpoint. The decision: **hand-write** a thin resource-client (codegen toolchain is overkill for 39 routes) with an **injectable transport seam** (DIP), borrowing openai-node's error/retry/stream/pagination patterns.

**Slug:** `r4-sdk-typescript`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r4-sdk-typescript-plan.md`
**Owner:** paulohenriquevn
**Generated:** 2026-06-22 via `/discover-execute`
**Confidence verdict:** SHIPPABLE (99.7 — 0 hard caps; research_coverage/reference_citations/blueprint_completeness 100, structural_risk 98) via `/discover-confidence` 2026-06-22

## Context

R4.2 (SDK TypeScript) is the next user-value milestone: today a developer hand-rolls `fetch` against 39 `/v1` routes. The REST surface is stable (rc.29 OpenAPI public contract; rc.31 observability + global error handling with SQLSTATE→HTTP + `Retry-After`; rc.32 hybrid retrieval; rc.33 SSE answers; rc.34 reranking). Per Unbreakable Rule 9 (Não Reinvente), we study prior art before coding. Our `/v1/answers/stream` already emits SSE in a `delta|citations|done` framing — openai-node's SSE parser is a direct analog. Borrowed patterns are filtered through `.claude/rules/architecture.md` (DIP — transport is an injectable seam) and `.claude/rules/testing.md` (test pyramid).

## Objective

Decide the concrete architecture of `@usetheo/rag-sdk` — client core, resource layout, error model, resilience, iteration patterns (pagination + streaming), and build/test tooling — grounded in three real SDKs.

---

## Coverage Corner 1 — Integration Tests

### openai-node

- **Pattern**: tests build the request and assert on the resulting `Request` object **without** intercepting HTTP — they exercise the client's request-construction logic directly. Mocking is Jest's built-in mock `fetch`, no external HTTP-mock library. Citation: `.claude/knowledge-base/references/openai-node/tests/index.test.ts:22` (`test('they are used in the request', ...)` asserts `req.headers.get('x-my-default-header')` on a `client.buildRequest(...)` result).
- **Coverage**: request building (headers, auth, query) unit-tested against the `Request` object; the transport itself is treated as a seam.

### stripe-node

- **Pattern**: uses **`nock`** to intercept HTTP at the network layer, plus pure-logic unit tests on static methods. Citation: `.claude/knowledge-base/references/stripe-node/test/RequestSender.spec.ts:3` (`import nock = require('nock')`); `.claude/knowledge-base/references/stripe-node/test/RequestSender.spec.ts:125` (`describe('_shouldRetry', ...)` calls `RequestSender._shouldRetry(new HttpClientResponse(409,{}),1,1)` and asserts `false`).
- **Runner**: Mocha + Chai (`.claude/knowledge-base/references/stripe-node/package.json:42`).

### inngest-js

- **Pattern**: **`node-mocks-http`** fabricates request/response objects and invokes the handler directly. Citation: `.claude/knowledge-base/references/inngest-js/packages/inngest/src/components/InngestCommHandler.test.ts:1` (`import httpMocks from "node-mocks-http"`). Runner: vitest.

**Takeaway for us:** openai-node's "assert on the built `Request`, inject a fake `fetch`" approach needs **zero test deps** and aligns with `testing.md` (unit-test pure request logic; integration-test the boundary with a fake transport). We adopt it over nock.

---

## Coverage Corner 2 — Dependencies

### openai-node

| Dependency | Version | Why | Citation |
|---|---|---|---|
| _(runtime)_ | none | built-in Fetch API; **zero runtime deps** | `.claude/knowledge-base/references/openai-node/package.json:1` |
| `typescript` | 5.8.3 | build | `.claude/knowledge-base/references/openai-node/package.json:57` |
| `@swc/core`,`@swc/jest`,`jest`,`ts-jest` | — | compile + test | `.claude/knowledge-base/references/openai-node/package.json:29` |
| `eslint`,`prettier` | — | lint/format | `.claude/knowledge-base/references/openai-node/package.json:41` |

Codegen signal: `.claude/knowledge-base/references/openai-node/src/client.ts:1` — header "File generated from our OpenAPI spec by Stainless"; `.stats.yml` present.

### stripe-node

| Dependency | Version | Why | Citation |
|---|---|---|---|
| _(runtime)_ | none (`"dependencies": {}`) | built-in fetch / http | `.claude/knowledge-base/references/stripe-node/package.json:56` |
| `typescript` | 4.9.4 | build | `.claude/knowledge-base/references/stripe-node/package.json:49` |
| `mocha`,`chai`,`nock` | — | test + HTTP mock | `.claude/knowledge-base/references/stripe-node/package.json:42` |

Codegen signal: resources carry "File generated from our OpenAPI spec" headers (`.claude/knowledge-base/references/stripe-node/src/resources/Customers.ts:1`).

### inngest-js

| Dependency | Version | Why | Citation |
|---|---|---|---|
| `vitest`,`tsx`,`@biomejs/biome` | — | test + run + lint/format | `.claude/knowledge-base/references/inngest-js/packages/inngest/package.json:17` |

Hand-written (no codegen markers).

**Takeaway for us:** **zero runtime dependencies** is the norm for REST SDKs in 2026 (built-in `fetch`). We match it — KISS + no supply-chain surface (Rule 9 caveat: adopt nothing heavy without need).

---

## Coverage Corner 3 — Tools

### openai-node

- **TS strictness**: `strict: true` + `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noPropertyAccessFromIndexSignature`. Citation: `.claude/knowledge-base/references/openai-node/tsconfig.json:20`.
- **Test/lint/build**: `./scripts/test` (jest, Node 20/22/24 matrix), `./scripts/lint` (eslint+typecheck), `./scripts/build` (SWC). Citations: `.claude/knowledge-base/references/openai-node/.github/workflows/ci.yml:42` (lint), `:123` (test); `.claude/knowledge-base/references/openai-node/package.json:1` (scripts → `./scripts/*`).

### stripe-node

- **CI**: `just lint-check` + `just format-check` + `just ci-test` (mocha) on Node 18/20/22/24; spins up `stripe-mock`. Citations: `.claude/knowledge-base/references/stripe-node/.github/workflows/main.yml:51` (lint), `:114` (test).

### inngest-js

- **TS strictness**: `strict: true`, `module: "Preserve"`, `target: ES2022`, `noUncheckedIndexedAccess`. Citation: `.claude/knowledge-base/references/inngest-js/packages/inngest/tsconfig.json:24`.
- **Lint/test/build**: `biome check`, `vitest run`, `tsc + tsdown`. Citation: `.claude/knowledge-base/references/inngest-js/packages/inngest/package.json:16`.

**Takeaway for us:** our monorepo already uses **vitest + strict NodeNext TS + pnpm**. We mirror inngest-js's vitest lane and our own existing tsconfig strictness rather than openai-node's jest/SWC toolchain — consistency with `packages/api` and `packages/core` beats importing a second test stack.

---

## Coverage Corner 4 — Techniques

### T1 — Client core + resource composition

| Project | Approach | Citation |
|---|---|---|
| openai-node | `Authorization: Bearer ${apiKey}` injected in `buildHeaders()`; `baseURL` defaults to `https://api.openai.com/v1`; HTTP verbs `get/post/...<Rsp>(path, opts?): APIPromise<Rsp>` delegate to a private `makeRequest()`; resources extend `APIResource` and are attached as fields (`chat: API.Chat = new API.Chat(this)`). | `.claude/knowledge-base/references/openai-node/src/client.ts:563` (Bearer), `:378` (baseURL), `:664` (verbs); `.claude/knowledge-base/references/openai-node/src/core/resource.ts:1`; `.claude/knowledge-base/references/openai-node/src/resources/chat/chat.ts:53` |
| stripe-node | `_makeRequest(method, path, params, options, spec)` on `StripeResource`; resources (`CustomerResource extends StripeResource`) call `this._makeRequest(...)`; attached as `this.customers = new resources.CustomerResource(this)`. | `.claude/knowledge-base/references/stripe-node/src/StripeResource.ts:59`; `.claude/knowledge-base/references/stripe-node/src/resources/Customers.ts:32`; `.claude/knowledge-base/references/stripe-node/src/stripe.core.ts:1` |

Both share the **resource-namespace** shape: a base `Resource` holds a back-reference to the client; concrete resources expose typed methods; the client wires resource instances as fields so callers write `client.<resource>.<method>()`.

### T2 — Error hierarchy + retry/backoff

| Project | Error tree | Retry policy | Citation |
|---|---|---|---|
| openai-node | `OpenAIError` → `APIError` → status subclasses: `BadRequestError`(400), `AuthenticationError`(401), `PermissionDeniedError`(403), `NotFoundError`(404), `ConflictError`(409), `UnprocessableEntityError`(422), `RateLimitError`(429), `InternalServerError`(≥500); plus `APIConnectionError`/`APIConnectionTimeoutError`/`APIUserAbortError`. | retry 429/≥500/timeouts; backoff `min(0.5·2^n, 8s)` × `(1 − rand·0.25)` jitter; `maxRetries` default **2**; honors `retry-after-ms` + `Retry-After` (sec or HTTP-date). | `.claude/knowledge-base/references/openai-node/src/core/error.ts:8` (APIError), `:129` (subclasses); `.claude/knowledge-base/references/openai-node/src/client.ts:323` (maxRetries), `:978` (shouldRetry), `:1009` (Retry-After), `:1040` (backoff) |
| stripe-node | `StripeError` → `StripeCardError`(402), `StripeInvalidRequestError`(400/404), `StripeAuthenticationError`(401), `StripePermissionError`(403), `StripeRateLimitError`(429), `StripeConnectionError`, `StripeIdempotencyError`, OAuth errors; built via `generateV1Error()`/`generateV2Error()` factories. | retry connection-closed/409/≥500; backoff `min(init·2^(n−1), maxDelay)` × `0.5(1+rand)` jitter; `maxNetworkRetries` config; `Retry-After` capped 60s. | `.claude/knowledge-base/references/stripe-node/src/Error.ts:91` (base), `:149`–`:244` (subclasses); `.claude/knowledge-base/references/stripe-node/src/RequestSender.ts:259` (shouldRetry), `:316` (backoff), `:329` (Retry-After) |

Both map HTTP status → a dedicated error subclass and retry the same family (429/5xx/connection) with exponential backoff + jitter + `Retry-After`. openai-node's tree matches **our rc.31 error handling exactly** (23505→409, 23503→422, 40001/40P01→503+Retry-After).

### T3 — Auto-pagination + SSE streaming

| Concern | openai-node | stripe-node |
|---|---|---|
| Pagination | `AbstractPage<Item>` implements `AsyncIterable<Item>`; `PagePromise` lets `for await (const x of client.list())` work unawaited; `CursorPage` uses `has_more` + cursor from last item `id` (also `ConversationCursorPage` `last_id`, `NextCursorPage` `next`). | `V1ListIterator` (`has_more` + `starting_after`/`ending_before`), `V1SearchIterator` (`next_page`), `V2ListIterator` (`next_page_url`); `autoPagingEach`/`autoPagingToArray`/`Symbol.asyncIterator` attached to the returned promise. |
| Citation | `.claude/knowledge-base/references/openai-node/src/core/pagination.ts:13` (AbstractPage), `:75` (PagePromise), `:157` (CursorPage) | `.claude/knowledge-base/references/stripe-node/src/autoPagination.ts:133` (V1ListIterator), `:172` (V2ListIterator); `.claude/knowledge-base/references/stripe-node/src/StripeResource.ts:148` (attach) |
| SSE streaming | `Stream<Item>` with `fromSSEResponse()`; `_iterSSEMessages()` + `SSEDecoder` parse `event:`/`data:` framing via double-newline detection; `[DONE]` sentinel stops iteration; throws `APIError` on `data.error`; `controller.abort()` on caller break. | **None — Stripe is not a streaming API (honest gap).** |
| Citation | `.claude/knowledge-base/references/openai-node/src/core/streaming.ts:21` (Stream), `:34` (fromSSEResponse), `:53` (`[DONE]`), `:219` (_iterSSEMessages) | `.claude/knowledge-base/references/stripe-node/src/autoPagination.ts:1` (no SSE in file tree) |

Our `/v1/answers/stream` emits exactly the `event:`/`data:` framing openai-node's `Stream` consumes; its `[DONE]`/abort handling is the template for our `answers.stream()` returning `AsyncIterable<AnswerDelta>`. Our cursor list endpoints (chunks, elements) map onto openai-node's `CursorPage` (`has_more` + `next`).

---

## Cross-cutting Comparison

| Dimension | openai-node | stripe-node | inngest-js |
|---|---|---|---|
| Integration-test style | assert on built `Request` + mock `fetch` (zero dep) `tests/index.test.ts:22` | `nock` network intercept `test/RequestSender.spec.ts:3` | `node-mocks-http` `...InngestCommHandler.test.ts:1` |
| Runtime deps | none `package.json:1` | none `package.json:56` | none (monorepo) |
| Resource model | `APIResource` + field wiring `resources/chat/chat.ts:53` | `StripeResource` + field wiring `resources/Customers.ts:32` | function registration (not REST) |
| Error model | `APIError` → 8 status subclasses `core/error.ts:129` | `StripeError` → factory subclasses `Error.ts:91` | `NonRetriableError`/`RetryAfterError` |
| Retry | `min(0.5·2^n,8s)`+25% jitter, n=2 `client.ts:1040` | `min(init·2^n,max)`+50% jitter `RequestSender.ts:316` | platform-managed |
| Streaming | SSE `Stream`+`[DONE]` `core/streaming.ts:34` | none | durable execution |
| Codegen | Stainless `client.ts:1` | internal OpenAPI codegen `Customers.ts:1` | hand-written |
| Test runner | jest | mocha+chai | vitest |

## ADRs

### D1 — Hand-write the SDK; do NOT adopt a codegen toolchain

**Decision:** Author `@usetheo/rag-sdk` by hand (typed resource clients), NOT via Stainless or an OpenAPI generator.

**Rationale:** Both openai-node and stripe-node are codegen, but they expose **hundreds** of endpoints maintained by dedicated SDK teams; codegen amortizes there. We have **39 stable routes** and already own the Zod contracts in `@usetheo/rag`. Stainless is an external SaaS toolchain (Rule 9: adopting heavy machinery for 39 routes is the anti-pattern, not the win); KISS favors ~1 file per resource hand-written against types we control.

**Alternatives considered:** Stainless codegen (rejected — external dep + SaaS lock-in for a 39-route surface); `openapi-typescript` + a generic fetch wrapper (rejected — generates a low-level client, loses the ergonomic resource namespaces); full manual fetch with no SDK (rejected — that's the status quo we're replacing).

**Consequences:** we own every line (easy to review/debug); adding a route = adding a method (OCP-friendly); we must keep the SDK in sync with the API manually — mitigated by a contract test that asserts the SDK's route list against `GET /v1/openapi.json`.

### D2 — Transport is an injectable seam (DIP)

**Decision:** The SDK takes an injectable `fetch` (default: global `fetch`); all HTTP goes through one private `request()` method.

**Rationale:** `.claude/rules/architecture.md` § 2 (DIP at boundaries). openai-node proves this enables **zero-dep testing** — assert on the built `Request`, inject a fake `fetch` (`tests/index.test.ts:22`), no nock. Matches `testing.md` (mock at the boundary, not deep in business logic).

**Alternatives considered:** hard-code `fetch` (rejected — untestable without network/nock); depend on `axios`/`undici` (rejected — adds a runtime dep both reference SDKs avoid).

**Consequences:** zero runtime deps; tests use a fake `fetch`; advanced users can pass a custom transport (proxy, instrumentation).

### D3 — Error hierarchy mirrors openai-node, aligned to our rc.31 status map

**Decision:** `RagError` (base) → `RagAPIError` → status subclasses: `BadRequestError`(400), `AuthenticationError`(401), `PermissionDeniedError`(403), `NotFoundError`(404), `ConflictError`(409), `UnprocessableEntityError`(422), `RateLimitError`(429), `InternalServerError`(≥500); plus `RagConnectionError`/`RagConnectionTimeoutError`/`RagUserAbortError`. A status→class factory builds the right subtype from the response.

**Rationale:** openai-node's tree (`core/error.ts:129`) is the de-facto standard and **already matches our API's emitted statuses** (rc.31: 23505→409, 23503→422, 40001/40P01→503). Typed errors let SDK users `catch (e instanceof RateLimitError)`.

**Alternatives considered:** single generic `RagError` with a `.status` field (rejected — forces string/number matching, worse DX); copy stripe's factory-function style (rejected — class-per-status is cleaner in TS than `generateError()` dispatch).

**Consequences:** users get `instanceof`-checkable errors; the factory is one place to extend; the `Retry-After` value rides on `RateLimitError`/`InternalServerError` for D4.

### D4 — Retry with exponential backoff + jitter, honoring `Retry-After`

**Decision:** Retry 429/5xx/connection errors; backoff `min(base·2^n, cap)` with jitter; `maxRetries` default **2**; honor `Retry-After` (seconds + HTTP-date) — our API emits it on 503/40001 (rc.31).

**Rationale:** both reference SDKs converge on this exact policy (`client.ts:1040`, `RequestSender.ts:316`). Our rc.31 error handler sets `Retry-After` on transient DB-contention 503s — the SDK MUST honor it to avoid hammering.

**Alternatives considered:** no retries (rejected — transient 503s are expected per rc.31); infinite retries (rejected — Unbreakable Rule 8 anti-pattern: retry without ceiling); fixed delay (rejected — no jitter → thundering herd).

**Consequences:** resilient by default; `maxRetries: 0` opt-out; idempotency caveat — only retry idempotent verbs by default (GET + our 202-async ingest POSTs are safe; document the boundary).

### D5 — SSE streaming via an openai-node-style `Stream` AsyncIterable

**Decision:** `client.answers.stream(req)` returns `AsyncIterable<AnswerDelta>` parsing our `event: delta|citations|done` SSE; stop on `done`; surface `event: error` as a thrown `RagAPIError`; `AbortController` cancels (closes the HTTP body → server's AbortSignal fires, our rc.33 cost-control path).

**Rationale:** our `/v1/answers/stream` (rc.33) emits exactly the `event:`/`data:` framing openai-node's `Stream.fromSSEResponse()` consumes (`core/streaming.ts:34`); reusing the pattern means `for await (const delta of stream)` ergonomics + tested abort handling.

**Alternatives considered:** callback/EventEmitter API (rejected — `for await` is the modern idiom, matches openai-node); raw `ReadableStream` exposed to the user (rejected — leaks transport detail, no typed deltas).

**Consequences:** symmetrical sync (`answers.create`) + streaming (`answers.stream`) API; abort wired to our server's cost-control AbortSignal.

### D6 — Cursor auto-pagination for list endpoints

**Decision:** List endpoints (`documents`, `chunks`, `elements`, `collections`, …) return a `CursorPage<T>` implementing `AsyncIterable<T>` with `has_more` + `next` cursor; `for await (const item of client.documents.list())` auto-fetches pages.

**Rationale:** our list endpoints are already cursor-paginated; openai-node's `CursorPage` (`core/pagination.ts:157`) is the minimal AsyncIterable contract for this. Stripe's multi-iterator zoo (`autoPagination.ts:133`) is more than we need (we have one cursor style).

**Alternatives considered:** return raw `{data, has_more, next}` and make users loop (rejected — worse DX, every user re-implements the loop); offset pagination (rejected — our API is cursor-based).

**Consequences:** ergonomic iteration; one `CursorPage` class reused across resources (DRY).

### D7 — Tooling: reuse our monorepo stack (vitest + strict NodeNext + pnpm)

**Decision:** Place the SDK at `packages/sdk` (`@usetheo/rag-sdk`); test with **vitest**, build with our existing strict TS config, zero runtime deps.

**Rationale:** consistency with `packages/api` + `packages/core` beats importing openai-node's jest/SWC stack. inngest-js shows vitest + strict TS is a complete SDK toolchain (`...inngest/package.json:16`). Zero runtime deps matches both REST references.

**Alternatives considered:** jest (rejected — second test stack in the monorepo); tsup/SWC bundler (rejected — our packages already compile with tsc).

**Consequences:** the SDK rides existing CI lanes; contributors use one test runner across packages.

## Recommendations for the project

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | Scaffold `packages/sdk` (`@usetheo/rag-sdk`), zero runtime deps, vitest, strict TS | D1, D7, Q4, Q5, architecture.md | HIGH |
| 2 | Implement `RagClient` core: injectable `fetch`, `baseURL`, Bearer auth, single private `request()` | D2, Q1, architecture.md § 2 | HIGH |
| 3 | Implement error hierarchy + status→class factory matching rc.31 statuses | D3, Q2 | HIGH |
| 4 | Implement retry (429/5xx/connection, backoff+jitter, honor `Retry-After`, `maxRetries=2`) | D4, Q2 | HIGH |
| 5 | Implement resource namespaces (`collections`,`documents`,`retrievals`,`answers`,`chunks`,`elements`,`webhook_endpoints`,`api_keys`,`members`) as typed methods | D1, Q1 | HIGH |
| 6 | Implement `answers.stream()` SSE `AsyncIterable<AnswerDelta>` + abort | D5, Q3 | HIGH |
| 7 | Implement `CursorPage<T>` auto-pagination for list endpoints | D6, Q3 | MEDIUM |
| 8 | Contract test: SDK route list ⟷ `GET /v1/openapi.json` (catches drift from D1's manual sync) | D1, testing.md | MEDIUM |
| 9 | Test via injected fake `fetch` (no nock); unit-test request building + retry logic, integration-test resources against an in-memory transport | D2, Q6, testing.md | HIGH |

## Blocked questions (if any)

| Question | Reason | Suggested human follow-up |
|---|---|---|
| — | None — all 6 questions answered with verified citations | — |

## Halt-loop progress (audit trail)

- Questions answered: 6 / 6
- Questions blocked: 0
- Coverage corners populated: 4 / 4 (tests, deps, tools, techniques)
- ADRs synthesized: 7 (D1–D7)
- Citations: all to `.claude/knowledge-base/references/{openai-node,stripe-node,inngest-js}` (paths verified on disk)
- Execution mode: direct Fase-B deep-read (research agent) — bounded scope, no ralph-loop needed (per `loop-engine-convention.md`: multi-step research → Agent)

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/r4-sdk-typescript-plan.md`
- Edge-cases: `.claude/knowledge-base/reviews/r4-sdk-typescript-edge-cases-2026-06-22.md`
- Confidence report: `.claude/knowledge-base/reviews/r4-sdk-typescript-confidence-2026-06-22.md` (generated by `/discover-confidence`)
- Project rules linked: `.claude/rules/architecture.md` (DIP), `.claude/rules/testing.md` (pyramid), Unbreakable Rule 9 (Não Reinvente)
