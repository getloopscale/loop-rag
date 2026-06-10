# Plan: r3-3-streaming-sse — Streaming answers via SSE

> **Version 1.0** — adds `generateStream()` to `LlmProvider` interface (returns `AsyncIterable<LlmDelta>`), implements in OpenAI + stub providers, adds `answerStream()` to pipeline, and wires `POST /v1/answers` with `stream: true` to return SSE. Gate: `delta_events_count > 1 AND done_event_present AND first_delta_before_done`.

## Goal

> "Enable streaming answer generation so that consumers receive incremental text deltas via SSE when `POST /v1/answers` includes `stream: true`, measured by contract tests returning GREEN with ≥ 8 assertions covering: delta events emitted, done event present, first delta before done, non-stream still works, citation extraction on complete text."

## Objective

- [ ] `LlmProvider.generateStream()` returns `AsyncIterable<LlmDelta>`
- [ ] OpenAI provider implements streaming via `openai` SDK stream API
- [ ] Stub provider implements streaming by chunking static text
- [ ] `pipeline.answerStream()` yields `AnswerDelta` events (delta / citations / done)
- [ ] `POST /v1/answers` with `stream: true` returns SSE (`text/event-stream`)
- [ ] Non-streaming `POST /v1/answers` still works unchanged

## ADRs

### D1 — SSE format (not WebSocket, not NDJSON)

**Decision:** `text/event-stream` (Server-Sent Events). Each event is `data: {json}\n\n`. Event types: `delta` (text chunk), `citations` (post-stream), `done` (terminal).

**Rationale:** SSE is the standard for LLM streaming (OpenAI, Anthropic, Cohere all use it). WebSocket is bidirectional (overkill). NDJSON lacks event typing.

**Alternatives rejected:**
- WebSocket: rejected — overkill for unidirectional stream
- NDJSON: rejected — no event type discrimination

### D2 — generateStream optional on LlmProvider

**Decision:** `generateStream?()` is optional on the interface. Providers that don't support streaming simply don't implement it. Pipeline checks presence before calling.

**Alternatives rejected:**
- Required on all providers: rejected — forces stub to implement streaming unnecessarily for non-stream callers
