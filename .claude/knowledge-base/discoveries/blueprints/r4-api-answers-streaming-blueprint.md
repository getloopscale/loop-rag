# Blueprint: SSE streaming for `/v1/answers` (`r4-api-answers-streaming`)

**Date:** 2026-06-22
**Method:** in-repo investigation (prior art is the lib's own R3.3 + our Hono dependency — per `cycle-discover` "do NOT trigger DISCOVER for questions answered by reading your own code"; no web research needed).

## Q1 — Is the lib ready? (the gating question)

**YES — R3.3 shipped on the lib side, fully implemented + tested.**

- `Pipeline.answerStream(question, opts): AsyncIterable<AnswerDelta>` — `packages/core/src/domain/pipeline/index.ts:57` → `answer-stream.ts`.
- `AnswerDelta` union — `packages/core/src/domain/pipeline/types.ts:97-101`:
  - `{ type: 'delta'; text: string }` (zero or more)
  - `{ type: 'citations'; citations; retrieved_chunks }` (exactly one, after deltas)
  - `{ type: 'done'; id; trace_id; created_at }` (exactly one, last)
- `LlmProvider.generateStream?()` implemented in OpenAI provider (SDK stream) + stub (word-level chunking). CHANGELOG R3.3: gate `delta_events_count > 1 AND done_event_present AND first_delta_before_done`, 6 lib tests.
- Event sequence (from `answer-stream.ts:42-52`): `query` → `buildMessages` → `for await generateStream` (yield `delta`) → `extractCitations(fullText)` → yield `citations` → yield `done`.
- Throws BEFORE first yield: `PipelineError` if `generateStream === undefined`; `RetrieverError`/`EmbedderError` from `queryImpl` (lazy — runs on first pull of the generator).

⇒ This is an **API-wiring slice**, exactly like `r4-api-hybrid-retrieval`. Zero lib changes.

## Q2 — Hono SSE API (our dependency, hono@4.12.25)

`import { streamSSE } from 'hono/streaming'`:

- `streamSSE(c, async (stream) => {...}, onError?) => Response` — sets `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`.
- `stream.writeSSE({ event?, data, id?, retry? })` — `data: string | Promise<string>`.
- `StreamingApi` base: `stream.aborted` (boolean), `stream.onAbort(fn)`, `stream.close()`, `stream.closed`.

## Q3 — Design decisions (→ plan ADRs)

| # | Decision | Rationale | Rejected alternative |
|---|---|---|---|
| D1 | **New endpoint `POST /v1/answers/stream`** (separate route) | Keeps non-streaming `/v1/answers` byte-identical (back-compat); register-only OpenAPI like all routes; one response type per route (clean contract). | `stream: true` flag on `/v1/answers` → one route returns JSON OR SSE, muddies OpenAPI + clients; `Accept: text/event-stream` negotiation → more client-fragile. |
| D2 | **Map each `AnswerDelta` to an SSE event named by `delta.type`** (`event: delta\|citations\|done`, `data: <JSON>`) | Client switches on `event`; mirrors the lib's own discriminated union 1:1; idiomatic SSE. | One opaque `data` blob with embedded type → client must JSON-parse every frame to route. |
| D3 | **Validate body + collection BEFORE opening the stream** (400/422/404 as normal JSON) | Once `streamSSE` commits 200 + headers, status can't change. Pre-stream validation gives proper HTTP errors for the deterministic cases — identical to the non-streaming handler. | Open stream then emit error event for validation too → clients lose proper HTTP status for bad requests. |
| D4 | **Mid-stream failures emit `event: error` then close** (status already 200) | After headers are sent, an LLM/retriever failure mid-generation cannot change the HTTP status — industry standard (OpenAI streaming does the same) is an in-band error frame. Use a try/catch in the cb + `onError` fallback. | Throw → Hono aborts the connection with no diagnostic for the client. |
| D5 | **Wire client-disconnect → AbortSignal** (`stream.onAbort` aborts an `AbortController` passed as `opts.signal`) | Cost control: when the client hangs up, stop the LLM call (the lib's `answerStream` honors `opts.signal`, and the OpenAI provider passes it as a request option per CHANGELOG #15). | Ignore aborts → orphaned LLM calls keep billing after the client left. |
| D6 | **Set `X-Accel-Buffering: no`** on the response | Disables nginx/proxy buffering so deltas reach the client immediately (the whole point of streaming). | Rely on defaults → reverse proxies buffer the stream, defeating streaming. |
| D7 | **Inject the same `pipeline` already in `AnswersRoutesDeps`** | `pipeline.answerStream` is on the same `Pipeline` interface; the streaming route registers alongside `registerAnswersRoutes`. Test seam: inject a stub pipeline whose `answerStream` yields known deltas. | A second pipeline dep → duplication. |

## Q4 — Failure scenarios (external I/O = LLM provider + Postgres)

| Failure | When | Behavior |
|---|---|---|
| Provider lacks `generateStream` | first pull → `PipelineError` | pre-first-write: emit `event: error` data `{error:'streaming_unsupported'}`; close. |
| LLM 5xx / timeout mid-stream | during `for await` | emit `event: error` data `{error:'llm_unavailable'}`; close. |
| Retriever/embedder error | first pull (queryImpl) | emit `event: error`; close. |
| Client disconnect | any time | `onAbort` → abort signal → lib stops; no further writes. |

## Q5 — Testability

Integration test injects a **stub pipeline** with an async-generator `answerStream` yielding `delta`×N → `citations` → `done`; POST to `/v1/answers/stream`; read the full SSE body text; assert: ≥1 `event: delta`, exactly one `event: citations`, exactly one `event: done`, in order; deltas precede done. Plus: validation errors return JSON (not SSE); a stub whose `answerStream` throws mid-stream → body contains `event: error`. Contract test asserts the route is registered + 200 + `content-type: text/event-stream`.

## Verdict

SHIPPABLE_WITH_CAVEATS — design fully grounded in in-repo prior art; the only net-new surface is the SSE production semantics (D3-D6), which are standard and testable. No new dependency (`hono/streaming` is part of the already-installed `hono`).
