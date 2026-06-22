---
slug: r4-api-answers-streaming
created_at: 2026-06-22
goal: Expose the lib's pipeline.answerStream over Server-Sent Events at POST /v1/answers/stream so RAG answers stream token-by-token, measured by answers-stream.integration.test.ts asserting an ordered delta*→citations→done SSE sequence with validation errors still returned as JSON and mid-stream failures surfaced as event:error.
---

# Plan: SSE streaming for `/v1/answers` (`r4-api-answers-streaming`)

> **Version 1.0** — The lib (`@usetheo/rag`) already ships R3.3 streaming: `Pipeline.answerStream(question, opts): AsyncIterable<AnswerDelta>` (`pipeline/index.ts:57` → `answer-stream.ts`) yielding `delta`* → `citations` → `done`, backed by `LlmProvider.generateStream?()` (OpenAI SDK stream + stub), fully unit-tested. The API does NOT expose it: `POST /v1/answers` only calls `pipeline.answer` (non-streaming) and the roadmap marks *"Streaming SSE DEFERRED para R4.1.5.x (depende de R3.3 na lib)"*. R3.3 has shipped. This slice adds a new `POST /v1/answers/stream` endpoint that bridges `pipeline.answerStream` to Hono's `streamSSE` helper, mapping each `AnswerDelta` to a typed SSE event, with pre-stream body validation as normal JSON errors, mid-stream failures as an `event: error` frame, and client-disconnect wired to an `AbortSignal` for LLM cost control. **Zero lib changes, zero new dependency** (`hono/streaming` is part of the already-installed `hono`).

## Goal

> Enable `@usetheo/rag-api` callers to stream RAG answers token-by-token so that `POST /v1/answers/stream` emits Server-Sent Events (`delta`* → `citations` → `done`) bridged from `pipeline.answerStream`, measured by `answers-stream.integration.test.ts` asserting ≥ 1 `event: delta` then exactly one `event: citations` then one `event: done` in order, with body-validation errors still returned as JSON and mid-stream failures surfaced as `event: error`.

## Context

`packages/api/ROADMAP.md` lists `answer` as *"POST /v1/answers (non-streaming MVP; streaming SSE adiado para R3.3)"* (line 43) and R4.1.5 notes *"Streaming SSE DEFERRED para R4.1.5.x (depende de R3.3 na lib)"* (line 101); the dependency line states *"R3.3 (streaming SSE na lib) destrava streaming no R4.1.5"* (line 193). R3.3 is now done on the lib side (CHANGELOG: *"R3.3 Streaming answers (SSE): LlmProvider.generateStream?() returns AsyncIterable<LlmDelta> … pipeline.answerStream() yields AnswerDelta events (delta → citations → done) … 6 new tests"*). Token-by-token streaming is the single highest user-visible UX lever for a RAG product (the difference between a chat that feels instant vs one that hangs for seconds). This slice closes the API gap — the same shape as `r4-api-hybrid-retrieval` (lib-ready → API-wiring). Investigation recorded in `knowledge-base/discoveries/blueprints/r4-api-answers-streaming-blueprint.md`.

## Baseline Context (deep review of current state)

### Files that will be touched

| File | LoC today | Last commit (sha + date) | Why it exists today | Invariants to preserve |
|---|---|---|---|---|
| `packages/api/src/server/handlers/answers.ts` | 129 | `dcf5ee2` (2026-06-20) | `POST /v1/answers` (non-streaming) + `answersRouteDefs` (register-only OpenAPI) | non-streaming route byte-identical; reuse `AnswerRequestSchema`, `AnswersRoutesDeps`, validation order (400/422/404), `mapDomainErrorToResponse` |
| `packages/api/src/server/handlers/answers-stream.ts` (NEW) | 0 | — | (NEW) SSE handler bridging `pipeline.answerStream` → `streamSSE` + `answersStreamRouteDefs` | — |
| `packages/api/src/server/app.ts` | 414 | `0a1fe7e` (2026-06-22) | composition root; registers `answersRouteDefs` + `registerAnswersRoutes` when pipeline present (`app.ts:396,404`) | register the stream route def unconditionally; mount the live stream handler alongside `registerAnswersRoutes` (pipeline-gated); no other behavior change |
| `packages/api/tests/contract/answers-stream.contract.test.ts` (NEW) | 0 | — | (NEW) in-memory stub-pipeline contract tests (sequence, validation→JSON, mid-stream error) | — |
| `packages/api/tests/integration/answers-stream.integration.test.ts` (NEW) | 0 | — | (NEW) real-pgvector + stub-LLM end-to-end SSE sequence + abort | — |
| `packages/api/tests/contract/answers.contract.test.ts` | 334 | `1c6f097` (2026-06-17) | existing non-streaming contract tests incl. stub pipelines with `answerStream` generators | must keep passing (non-streaming regression guard); stub pattern reused |
| `CHANGELOG.md` | — | `ebafd0e` (2026-06-22) | public contract | add `[Unreleased] § Added` entry |
| `packages/api/ROADMAP.md` | — | `ebafd0e` (2026-06-22) | roadmap | post-merge: note streaming DONE |

### Current callers / dependents

- **Symbol:** `registerAnswersRoutes(app, { collectionsRepo, pipeline })` (`answers.ts:88`, called `app.ts:404`) — sole caller is `createApp`. The new stream route is registered in the same place (same `AnswersRoutesDeps`).
- **Symbol:** `answersRouteDefs` (`answers.ts:60`, registered `app.ts:396`) — the new `answersStreamRouteDefs` is registered in the same unconditional loop.
- **Symbol:** `Pipeline.answerStream` (`@usetheo/rag/pipeline`, `pipeline/types.ts:107`) — production callers today: none in the API (lib-internal only). This slice adds the API stream handler as the first API caller.
- **Symbol:** `AnswerDelta` (`@usetheo/rag/pipeline`, `pipeline/types.ts:97`) — consumed by the new handler to map to SSE events.
- **Symbol:** `streamSSE` / `SSEStreamingApi` (`hono/streaming`, hono@4.12.25) — new API caller; `writeSSE({event, data, id?})`, `stream.onAbort(fn)`, `stream.aborted`, `stream.close()`.
- **Symbol:** `AnswerRequestSchema`, `AnswersRoutesDeps`, `mapDomainErrorToResponse` (`answers.ts`, `_internal/helpers.ts`) — reused by the stream handler for identical validation + error semantics.
- **External (other repos):** none.

### Domain glossary

- **SSE (Server-Sent Events)** — a one-way `text/event-stream` HTTP response of `event:`/`data:` frames; the browser `EventSource` / fetch-stream consumes them incrementally.
- **AnswerDelta** — the lib's streaming union: `{type:'delta',text}` (0+), `{type:'citations',citations,retrieved_chunks}` (1), `{type:'done',id,trace_id,created_at}` (1, last).
- **streamSSE** — Hono helper: `streamSSE(c, async (stream)=>{...}, onError?)` returns a `text/event-stream` Response; `stream.writeSSE({event,data})` writes one frame.
- **mid-stream error** — a failure (LLM 5xx, retriever error) that occurs AFTER the 200 + headers are committed; cannot change HTTP status, so surfaced as an in-band `event: error` frame (industry standard).
- **X-Accel-Buffering: no** — response header that disables reverse-proxy (nginx) buffering so frames reach the client immediately.

### Architecture boundaries affected

- **interface layer only:** the new handler lives in `packages/api/src/server/handlers/` and depends on the lib `Pipeline` port (`@usetheo/rag/pipeline`) + the Hono framework helper — same inward dependency direction as every other handler (`architecture.md § 1`). No new boundary crossed.
- **DIP:** the handler depends on the injected `Pipeline` interface (test seam: stub pipeline), not on a concrete LLM — unchanged from the non-streaming handler.

## Prior Art & Related Work

- **In-repo lib (the design source):** `packages/core/src/domain/pipeline/answer-stream.ts:14-52` (event sequence), `pipeline/types.ts:97-108` (`AnswerDelta` + `answerStream`), `llm-providers/types.ts:69-74` (`generateStream?`). R3.3 shipped + tested (CHANGELOG R3.3, 6 tests).
- **In-repo blueprint:** `knowledge-base/discoveries/blueprints/r4-api-answers-streaming-blueprint.md` (this slice's investigation — Q1 lib-ready, Q2 Hono API, Q3 design ADRs, Q4 failure scenarios, Q5 testability).
- **In-repo pattern (register-only OpenAPI + handler):** `handlers/answers.ts` (non-streaming sibling — reused validation + deps), `handlers/documents-content.ts` (separate-handler-for-related-route precedent).
- **In-repo dep:** `hono/streaming` (`streamSSE`) — hono@4.12.25, already installed; no new dependency.
- **In-repo test seam:** `tests/contract/answers.contract.test.ts:36-80` already builds stub pipelines with `answerStream` async-generators — reused verbatim for the streaming tests.

## Objective

- [ ] Sub-goal 1 — `POST /v1/answers/stream` exists, returns `text/event-stream`, and is registered in the OpenAPI spec.
- [ ] Sub-goal 2 — each `AnswerDelta` is mapped to a typed SSE event (`delta`/`citations`/`done`) in the lib's order.
- [ ] Sub-goal 3 — body-validation errors (400 empty/invalid_json, 422 invalid_request/collection_id, 404 collection_not_found) are returned as normal JSON BEFORE the stream opens.
- [ ] Sub-goal 4 — a failure after the stream opens is surfaced as an `event: error` frame and the stream closes (no crash).
- [ ] Sub-goal 5 — client disconnect aborts the LLM call via an `AbortSignal`.
- [ ] Sub-goal 6 — the non-streaming `POST /v1/answers` is unchanged (regression guard).

## ADRs

### D1 — New endpoint `POST /v1/answers/stream` (separate route, not a flag)

- **Decision:** add a dedicated SSE route + handler (`answers-stream.ts`), leaving `POST /v1/answers` byte-identical.
- **Rationale:** one response media type per route keeps the OpenAPI contract honest (a route that returns JSON OR SSE depending on a flag is undocumentable cleanly); register-only OpenAPI like every other route; mirrors the `documents-content.ts` separate-handler precedent (SRP).
- **Alternatives considered:** (a) `stream: true` body flag on `/v1/answers` — rejected: one route emitting two media types muddies the spec + clients. (b) `Accept: text/event-stream` content negotiation on `/v1/answers` — rejected: more client-fragile + the handler would branch on a header, mixing two response lifecycles in one function.
- **Consequences:** clean contract; one extra route def + handler; the non-streaming path carries zero risk.

### D2 — Map each `AnswerDelta` to an SSE event named by `delta.type`

- **Decision:** `stream.writeSSE({ event: delta.type, data: JSON.stringify(delta) })` for each yielded delta — `event: delta|citations|done`.
- **Rationale:** clients switch on the SSE `event` field (idiomatic `EventSource.addEventListener('delta', …)`); mirrors the lib's discriminated union 1:1; no client-side type-sniffing.
- **Alternatives considered:** one opaque `message` event with the type embedded in `data` — rejected: forces every client to JSON-parse + branch to route frames.
- **Consequences:** the SSE event vocabulary is part of the public contract (documented in OpenAPI description + CHANGELOG).

### D3 — Validate body + collection BEFORE opening the stream (JSON errors); mid-stream failures become `event: error`

- **Decision:** run the exact `answers.ts` validation chain (parse → 400/422 → 404 collection) and return JSON errors BEFORE calling `streamSSE`. Inside the stream callback, wrap the `for await` in try/catch; on error emit `event: error` (data `{error, detail}`) then close. `streamSSE`'s `onError` is the backstop.
- **Rationale:** once `streamSSE` commits 200 + headers, the HTTP status is frozen — deterministic client errors MUST get proper status codes (identical to non-streaming), while post-commit failures can only be reported in-band (OpenAI's streaming API does the same). Fail-fast at the boundary; fail-visible mid-stream (Unbreakable Rule 8).
- **Alternatives considered:** open the stream first and emit `event: error` for validation too — rejected: clients lose proper HTTP status for bad requests; breaks REST error semantics.
- **Consequences:** two error channels (HTTP status pre-stream, `event: error` post-stream) — documented explicitly so consumers handle both.

### D4 — Wire client-disconnect to an `AbortSignal`; set `X-Accel-Buffering: no`

- **Decision:** create an `AbortController`; `stream.onAbort(() => controller.abort())`; pass `controller.signal` as `answerStream` `opts.signal`. Set `X-Accel-Buffering: no` on the response.
- **Rationale:** when the client hangs up, stop the LLM call (cost control — the lib honors `opts.signal` and the OpenAI provider passes it as a request option per CHANGELOG #15); the header disables nginx/proxy buffering so deltas are not held back (defeating the feature).
- **Alternatives considered:** ignore aborts — rejected: orphaned LLM calls keep billing after the client left.
- **Consequences:** the handler owns an AbortController lifecycle; the cancellation path is tested.

## Drawbacks & Risks

| Drawback / Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Mid-stream errors can't return an HTTP status (already 200) | Medium | Surface as `event: error` frame + close; document both error channels in OpenAPI description + CHANGELOG; test the path | API |
| SSE responses are harder to test than JSON (must parse the frame stream) | Low | Read the full response body text and assert on `event:`/`data:` lines + ordering; deterministic stub pipeline | API |
| A client that ignores `event: error` may treat a truncated stream as success | Low | `done` is the explicit success terminator; clients MUST treat "stream ended without `done`" as failure — documented in the response description | API |
| Reverse proxies may buffer the stream | Low | `X-Accel-Buffering: no` header (D4); Hono sets `Cache-Control: no-cache` | Ops |

## Unresolved Questions

- Q1 — Should the stream emit periodic heartbeat/keepalive comments (`: ping`) to survive idle-connection timeouts? Deferred (YAGNI — no measured idle gap yet). **Corrected risk model (review F-dom-3):** the real exposure is **time-to-first-delta**, not inter-delta cadence — `answer-stream.ts` runs `queryImpl` (embed + pgvector ANN) + `buildMessages` to completion BEFORE the first `delta` byte, so a slow retrieval/embed could delay the first frame. Inter-delta cadence is continuous once the LLM starts. Production watch-item: if time-to-first-delta exceeds proxy idle timeouts, emit an initial `: keep-alive` comment immediately after opening the stream (1-line fix). No code change now.
- Q2 — Should `/v1/answers/stream` accept the same `strategy` field discussion as `/v1/answers` (currently neither exposes strategy)? Out of scope — strategy-on-answers is a separate deferred item (`r4-api-hybrid-retrieval` Q1); this slice only adds the streaming transport over the existing answer path.

## Dependencies

**(none — no new runtime dependency.)** `hono/streaming` (`streamSSE`, `SSEStreamingApi`) is a subpath of the already-installed `hono@4.12.25` (workspace dep of `@usetheo/rag-api`). `pipeline.answerStream` + `AnswerDelta` are existing exports of `@usetheo/rag` (already a workspace dep). No `package.json` change. Per Unbreakable Rule 9, nothing is reinvented.

## Dependency Graph

```
Phase 1 ──▶ T1.1 (SSE handler + route + wiring + contract tests)
                │
                ▼
            T1.2 (integration test — real pgvector + stub-LLM end-to-end + abort)
                │
                ▼
        Final Phase: Integration Validation
```

T1.1 blocks T1.2 (the integration test drives the wired route). Single phase + validation.

---

## Phase 1: Stream RAG answers over SSE

**Objective:** add `POST /v1/answers/stream` bridging `pipeline.answerStream` to `streamSSE`, proven by contract + integration tests.

### T1.1 — SSE streaming handler + route + wiring + contract tests

#### Objective
Add the `answers-stream.ts` handler (SSE bridge + OpenAPI def), wire it into `app.ts`, and prove the contract with an in-memory stub pipeline.

#### Why this step (action + reasoning)

1. **What this step does** — create `handlers/answers-stream.ts` exporting `registerAnswersStreamRoute(app, deps)` + `answersStreamRouteDefs`; the handler validates the body (reusing `answers.ts` semantics), then `streamSSE`-bridges `pipeline.answerStream` mapping each `AnswerDelta` to `writeSSE({event, data})`, with mid-stream try/catch → `event: error`, abort wiring, and `X-Accel-Buffering: no`. Register the def unconditionally + mount the handler in `registerAnswersRoutes`'s call site. Contract test with a stub pipeline.

2. **Why it is necessary now** — this is the whole feature (ADRs D1-D4). It must come before the integration test (T1.2 drives the wired route). The contract test (in-memory, deterministic stub) proves the SSE framing, ordering, validation-as-JSON, and mid-stream-error semantics WITHOUT a DB — the fast inner ring of the pyramid (`testing.md § 2`).

#### Evidence
- Non-streaming sibling + validation chain: `handlers/answers.ts:60-128`.
- Lib stream contract: `pipeline/answer-stream.ts:14-52`, `pipeline/types.ts:97-108`.
- Hono SSE API: `hono/streaming` `streamSSE`/`SSEStreamingApi` (blueprint Q2).
- Stub-pipeline test seam: `tests/contract/answers.contract.test.ts:36-80`.

#### Files to edit
```
packages/api/src/server/handlers/answers-stream.ts — (NEW) SSE handler + answersStreamRouteDefs
packages/api/src/server/app.ts — register answersStreamRouteDefs (unconditional) + mount handler (pipeline-gated)
packages/api/tests/contract/answers-stream.contract.test.ts — (NEW) RED contract tests
```

#### Deep file dependency analysis
- `answers-stream.ts` (NEW): imports `streamSSE` from `hono/streaming`; `AnswerDelta` type + `Pipeline` from `@usetheo/rag/pipeline`; reuses `AnswerRequestSchema` + `AnswersRoutesDeps` (export them from `answers.ts` if not already) + `getPrincipal` + `jsonErr`. Downstream: registered by `app.ts` only.
- `app.ts`: add `import { answersStreamRouteDefs, registerAnswersStreamRoute } from './handlers/answers-stream.js'`; add `for (const def of answersStreamRouteDefs) app.openAPIRegistry.registerPath(def)` next to line 396; call `registerAnswersStreamRoute(app, { collectionsRepo, pipeline })` next to line 404 (same pipeline-gated block).
- `answers.ts`: export `AnswerRequestSchema` + `AnswersRoutesDeps` (currently `AnswersRoutesDeps` is exported; ensure `AnswerRequestSchema` is exported for reuse — if not, export it; no behavior change).

#### Deep Dives
- SSE frame mapping: `for await (const d of pipeline.answerStream(question, {top_k, collection, signal})) await stream.writeSSE({ event: d.type, data: JSON.stringify(d) })`.
- Validation order (pre-stream, JSON): invalid_json→400; Zod fail→422 (collection_id path→invalid_collection_id) ; empty question→400; collection not found→404. IDENTICAL to `answers.ts`.
- Mid-stream error: wrap the `for await` in try/catch; on catch (only when `!stream.aborted`) `await stream.writeSSE({ event: 'error', data: JSON.stringify({ error: classifyStreamError(err) }) })`. `classifyStreamError` maps PipelineError→`streaming_failed`, RetrieverError(infra)/LlmProviderError/EmbedderError→`retrieval_infra_error`/`llm_unavailable`, with a **default arm `internal_error`** (EC-2 — never throws while building the error frame).
- Abort (EC-1): `const ac = new AbortController(); stream.onAbort(() => ac.abort());` pass `ac.signal`; guard the loop with `if (stream.aborted) break;` BEFORE each `writeSSE` so no write is attempted after the client disconnects.
- Invariant to preserve: the non-streaming `/v1/answers` handler is not touched (only `answers.ts` exports may widen).
- Edge cases: zero deltas (LLM returns empty) → still emit `citations` + `done`; aborted before first delta → no frames, stream closes.

#### Pseudo-code / Signatures
```pseudocode
export const answersStreamRouteDefs = [ createRoute({ method:'post', path:'/v1/answers/stream',
  security:[{bearerAuth:[]}], tags:['answers'], request:{...same as answers...},
  responses:{ 200:{description:'SSE stream: event delta*|citations|done; errors after open as event:error', content:{'text/event-stream':{schema: oz.string()}}}, 400:.., 404:.., 422:.., 503:.. } }) ]

function registerAnswersStreamRoute(app, { collectionsRepo, pipeline }):
  app.post('/v1/answers/stream', async (c) =>
    # --- pre-stream validation (JSON errors), identical to answers.ts ---
    body = parse/validate → return jsonErr(...) on failure
    collection = await collectionsRepo.get(principal.workspaceId, collection_id) → 404 if undefined
    # --- open SSE ---
    c.header('X-Accel-Buffering', 'no')
    return streamSSE(c, async (stream) =>
      ac = new AbortController(); stream.onAbort(() => ac.abort())
      try:
        for await (d of pipeline.answerStream(question, {top_k, collection: collection_id, signal: ac.signal})):
          await stream.writeSSE({ event: d.type, data: JSON.stringify(d) })
      catch (err):
        await stream.writeSSE({ event:'error', data: JSON.stringify({ error: classifyStreamError(err) }) })
    )

# Example (stub pipeline yields delta 'He', delta 'llo', citations, done):
# event: delta\ndata: {"type":"delta","text":"He"}\n\n
# event: delta\ndata: {"type":"delta","text":"llo"}\n\n
# event: citations\ndata: {"type":"citations",...}\n\n
# event: done\ndata: {"type":"done",...}\n\n
```

#### Tasks
1. Write `answers-stream.contract.test.ts` (RED — route 404 until registered).
2. Implement `answers-stream.ts` (handler + route def) (GREEN).
3. Wire into `app.ts` (register def + mount handler).
4. Export `AnswerRequestSchema` from `answers.ts` if needed for reuse.
5. Refactor: extract `classifyStreamError` if it grows; keep handler ≤ 500 LoC.

#### TDD
```
RED:     test_stream_route_returns_event_stream_content_type() — POST /v1/answers/stream → 200 + content-type text/event-stream
RED:     test_stream_emits_delta_then_citations_then_done_in_order() — stub pipeline yields 2 deltas+citations+done; body has event: delta ×2 then citations then done, ordered
RED:     test_stream_invalid_json_returns_400_json() — malformed body → 400 JSON (NOT sse)
RED:     test_stream_empty_question_returns_400_json() — whitespace question → 400 JSON
RED:     test_stream_collection_not_found_returns_404_json() — unknown collection → 404 JSON
RED:     test_stream_midstream_error_emits_error_event() — stub answerStream throws after 1 delta → body contains event: error + the request did not crash
RED:     test_stream_unexpected_error_emits_generic_error_event() — (EC-2) stub throws plain Error('boom') → event: error with generic code (internal_error), no crash
RED:     test_stream_no_write_after_abort() — (EC-1) after onAbort fires, no further writeSSE is attempted (guarded by stream.aborted)
GREEN:   Implement answers-stream.ts + wire app.ts
REFACTOR: Extract classifyStreamError if needed
VERIFY:  pnpm --filter @usetheo/rag-api test -- answers-stream
```

#### Concurrency tests (only when applicable)
The handler structures concurrency: an `AbortController` + `stream.onAbort` cancels the in-flight `answerStream` async iteration on client disconnect. The cancellation path is the invariant a single-threaded happy-path test cannot prove.

- **Cancellation propagation test:** `test_client_abort_aborts_answerstream_signal` — inject a stub pipeline whose `answerStream` records the `opts.signal`; simulate abort (call the captured `onAbort` handler OR abort the passed signal) and assert the signal becomes `aborted`. This is a **cancellation propagation** assertion — the acceptable race-aware shape per the rubric (single-threaded TDD cannot prove the disconnect→abort path).

#### Acceptance Criteria
- [ ] All 8 RED contract tests pass (incl. EC-1 abort-guard + EC-2 generic-error): `pnpm --filter @usetheo/rag-api test -- answers-stream` exits 0.
- [ ] Cancellation test passes: the abort handler aborts the signal passed to `answerStream` (asserted via captured signal `.aborted === true`).
- [ ] Non-streaming regression: `pnpm --filter @usetheo/rag-api test -- answers.contract` exits 0 (unchanged).
- [ ] Complexity ≤ 10: `pnpm --filter @usetheo/rag-api lint` reports zero `complexity` errors on `answers-stream.ts`.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors on changed files.
- [ ] Size ≤ 500: `wc -l packages/api/src/server/handlers/answers-stream.ts` returns ≤ 500.

#### DoD
- [ ] Contract tests green: `pnpm --filter @usetheo/rag-api test -- answers-stream` exits 0.
- [ ] Types clean: `pnpm -r typecheck` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors.
- [ ] Size budget respected: `wc -l packages/api/src/server/handlers/answers-stream.ts` returns ≤ 500.

### T1.2 — Integration test (real pgvector + stub-LLM end-to-end SSE)

#### Objective
Prove the full lib `answerStream` path streams over SSE against real pgvector with a stub LLM provider that supports `generateStream`.

#### Why this step (action + reasoning)

1. **What this step does** — add `answers-stream.integration.test.ts`: seed a corpus via `seedRetrievalCorpus`, build the app with a real pool + a stub `LlmProvider` whose `generateStream` yields word deltas (via `createAnswerPipeline` or an injected pipeline), POST to `/v1/answers/stream`, read the SSE body, assert the real `delta*→citations→done` sequence with ≥1 delta and citations referencing the seeded chunks.

2. **Why it is necessary now** — the contract test (T1.1) uses a stub pipeline; only an integration test proves the REAL lib `answerStream` (query → generateStream → extractCitations) bridges correctly over SSE end-to-end against real pgvector (`testing.md § 2`: boundaries use real implementations).

#### Evidence
- Existing answers integration harness: `tests/integration/answers-pg.integration.test.ts:29-40` (stub LlmProvider + real pgvector + `seedRetrievalCorpus`).
- Lib stream path: `answer-stream.ts:42-52`.

#### Files to edit
```
packages/api/tests/integration/answers-stream.integration.test.ts — (NEW) real-pgvector SSE end-to-end
CHANGELOG.md — [Unreleased] § Added entry
```

#### Deep file dependency analysis
- The test reuses `seedRetrievalCorpus`, `getPool`, `setupCleanDb`, `createTestApp`. It injects a stub `LlmProvider` with both `generate` and `generateStream` (word-level), built into a pipeline via `createAnswerPipeline` OR injected directly as `options.pipeline`. The describe block contains the literal `answers-stream` so `-t "answers-stream"` matches.

#### Deep Dives
- Stub LLM `generateStream`: `async function* generateStream(messages) { for (const w of ['Hello',' world']) yield { text: w }; }` (+ `generate` for the non-stream path completeness). Include a `[shortId]` marker so `extractCitations` yields ≥1 citation (mirror the non-streaming integration test's EC-1 pin).
- SSE parse: split body on `\n\n`; each frame has `event:` + `data:` lines; assert ordering delta→citations→done.
- Invariant: real `queryImpl` runs against pgvector (proves the lib path, not a stub).

#### Pseudo-code / Signatures
```pseudocode
const stubLlm = { generate: ..., async *generateStream() { yield {text:'Based on [<shortId>] '}; yield {text:'the answer.'} } }
app = createApp({ pool, embedder: stub, llmProvider: stubLlm })   # createAnswerPipeline wires answerStream
res = await app.request('/v1/answers/stream', { method:'POST', body: {question, collection_id} })
expect content-type text/event-stream; parse frames;
expect ≥1 event:delta, exactly 1 event:citations, exactly 1 event:done, ordered.
```

#### Tasks
1. Write `answers-stream.integration.test.ts` (RED until the route works end-to-end).
2. Update CHANGELOG `[Unreleased] § Added`.
3. Confirm the real `answerStream` path emits the SSE sequence.

#### TDD
```
RED:     test_real_answerstream_emits_sse_sequence() — real pgvector + stub generateStream → body: ≥1 event:delta, 1 event:citations, 1 event:done, ordered
RED:     test_real_stream_citations_reference_seeded_chunks() — the citations event's retrieved_chunks are from the seeded corpus
GREEN:   (handler from T1.1 already implements it; this proves the real path)
REFACTOR: None expected
VERIFY:  THEORAG_PG_URI=postgresql://therag:therag@localhost:5433/therag pnpm --filter @usetheo/rag-api test:integration -t "answers-stream"
```

#### Concurrency tests (only when applicable)
The cancellation invariant is covered at the contract level (T1.1 `test_client_abort_aborts_answerstream_signal`). This task adds no new concurrency surface beyond the real async iteration already exercised.

(none — single-threaded)

#### Acceptance Criteria
- [ ] Integration green: `THEORAG_PG_URI=postgresql://therag:therag@localhost:5433/therag pnpm --filter @usetheo/rag-api test:integration -t "answers-stream"` exits 0 with both tests passed.
- [ ] Existing answers integration unchanged: `THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration -t "answers"` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0 with zero errors.
- [ ] CHANGELOG updated: `grep -q "r4-api-answers-streaming" CHANGELOG.md` returns exit 0.

#### DoD
- [ ] Integration green: `THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration` exits 0.
- [ ] Types clean: `pnpm -r typecheck` exits 0.
- [ ] Lint clean: `pnpm --filter @usetheo/rag-api lint` exits 0.
- [ ] CHANGELOG `[Unreleased] § Added` updated.

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | `POST /v1/answers/stream` exists + SSE content-type | T1.1 | `test_stream_route_returns_event_stream_content_type` |
| 2 | delta*→citations→done event sequence (stub) | T1.1 | `test_stream_emits_delta_then_citations_then_done_in_order` |
| 3 | delta*→citations→done over REAL lib path | T1.2 | `test_real_answerstream_emits_sse_sequence` |
| 4 | Validation errors return JSON (400/404) not SSE | T1.1 | `test_stream_invalid_json_returns_400_json`, `test_stream_empty_question_returns_400_json`, `test_stream_collection_not_found_returns_404_json` |
| 5 | Mid-stream failure → event:error | T1.1 | `test_stream_midstream_error_emits_error_event` |
| 6 | Client abort → AbortSignal propagation | T1.1 | `test_client_abort_aborts_answerstream_signal` |
| 7 | Citations reference seeded chunks (real path) | T1.2 | `test_real_stream_citations_reference_seeded_chunks` |
| 8 | OpenAPI registers the stream route | T1.1 | `answersStreamRouteDefs` registered in app.ts (asserted via openapi contract if present; route reachability proves it) |
| 9 | Non-streaming /v1/answers unchanged | T1.1 | `answers.contract` regression green |
| 10 | (EC-2) unexpected error → generic error event (classify default arm) | T1.1 | `test_stream_unexpected_error_emits_generic_error_event` |
| 11 | (EC-1) no writeSSE after client abort | T1.1 | `test_stream_no_write_after_abort` |

**Coverage: 11/11 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases completed: both T1.1 and T1.2 DoD ticked.
- [ ] All tests passing: `pnpm --filter @usetheo/rag-api test` exits 0 AND `THEORAG_PG_URI=postgresql://therag:therag@localhost:5433/therag pnpm --filter @usetheo/rag-api test:integration` exits 0.
- [ ] Zero type errors: `pnpm -r typecheck` exits 0.
- [ ] Zero lint errors: `pnpm -r lint` exits 0 (pre-existing no-console warnings unaffected).
- [ ] File-size budget respected: `wc -l packages/api/src/server/handlers/answers-stream.ts` returns ≤ 500.
- [ ] CHANGELOG updated: `grep -q "r4-api-answers-streaming" CHANGELOG.md` returns exit 0 (Unbreakable Rule 6).
- [ ] Backward compatibility preserved: non-streaming `/v1/answers` byte-identical — `pnpm --filter @usetheo/rag-api test -- answers.contract` exits 0.
- [ ] Runtime-metric proof: the SSE sequence (≥1 delta, 1 citations, 1 done) is observed in the integration workload against real pgvector (`test_real_answerstream_emits_sse_sequence`).
- [ ] Plan archived after `/review` READY_TO_MERGE + PR merged: `test -f knowledge-base/plans/completed/r4-api-answers-streaming-plan.md` returns exit 0.

## Failure scenarios (when I/O external)

External I/O = LLM provider (streaming) + Postgres (retrieval inside `queryImpl`).

| Dependency | Failure mode | How the test reproduces it | Expected behavior |
|---|---|---|---|
| LLM provider (streaming) | provider lacks `generateStream` | stub pipeline whose `answerStream` throws `PipelineError` on first pull | `event: error` data `{error:'streaming_failed'}` emitted; stream closes; no crash (`test_stream_midstream_error_emits_error_event`) |
| LLM provider (streaming) | 5xx / drop mid-generation | stub `answerStream` yields 1 delta then throws | `event: error` after the delta; stream closes |
| Postgres (retrieval) | retriever error before first delta | (covered by the mid-stream-error path — queryImpl runs on first pull, error caught) | `event: error`; stream closes |
| Client | disconnect mid-stream | abort the controller / invoke `onAbort` | `answerStream` signal aborts (cost control); no further writes (`test_client_abort_aborts_answerstream_signal`) |

## Final Phase: Integration Validation (MANDATORY)

**Objective:** validate SSE streaming end-to-end against real pgvector.

### Execution
```
pnpm --filter @usetheo/rag-api test
THEORAG_PG_URI=postgresql://therag:therag@localhost:5433/therag pnpm --filter @usetheo/rag-api test:integration
pnpm -r typecheck
pnpm -r lint
```

### Acceptance Criteria
- [ ] All test suites green: `pnpm --filter @usetheo/rag-api test` AND `THEORAG_PG_URI=... pnpm --filter @usetheo/rag-api test:integration` each exit 0.
- [ ] Coverage on changed branches: the SSE map, validation, mid-stream-error, and abort branches are each exercised by a passing test (the 8 contract + 2 integration tests).
- [ ] Zero type errors: `pnpm -r typecheck` exits 0.
- [ ] Zero lint errors: `pnpm --filter @usetheo/rag-api lint` exits 0 (pre-existing no-console warnings excepted).
- [ ] Runtime-metric proof: `test_real_answerstream_emits_sse_sequence` asserts ≥1 `event: delta` + 1 `event: citations` + 1 `event: done` against real pgvector.
- [ ] Failure scenarios green: `test_stream_midstream_error_emits_error_event` + `test_stream_no_write_after_abort` pass.

### If Validation Fails
1. Separate plan-caused failures from pre-existing.
2. Fix all plan-caused failures before declaring complete.
3. Re-run the chain.
4. Log pre-existing issues in the PR description; they do not block.
