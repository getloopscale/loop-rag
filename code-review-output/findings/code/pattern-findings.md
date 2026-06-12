# Pattern Findings — Phase 3 Code Review

**Agent:** pattern-suggester
**Date:** 2026-06-11
**Target:** packages/core/src/domain/ + packages/api/src/server/

## Executive Summary

The LoopScaleRag codebase demonstrates mature, disciplined application of design patterns across both the core library and the API layer. All 5 canonical patterns examined (Strategy, Factory, Repository, Mediator/Pipeline, Observer/Pub-Sub) are applied correctly with clean structural signals. No misapplied patterns were found. No pattern suggestions are made because the two-signal minimum threshold was not met for any missing pattern, and the project's own YAGNI discipline (Rule of 3) correctly prevents premature abstraction.

## Findings by Pattern

### 1. Strategy (via DIP) -- applied_correctly

**Files:** `packages/core/src/domain/*/types.ts` (6 interface definitions)

Each pipeline component defines a narrow interface with 2+ concrete implementations:

| Interface | Implementations |
|---|---|
| `Loader<TIn>` | unpdf, remark-md, rehype-html, txt |
| `Chunker<TIn>` | recursive-character, heading-aware |
| `Embedder` | stub, openai (local DEFERRED) |
| `Retriever` | vector, keyword, hybrid |
| `Reranker` | stub, local cross-encoder |
| `LlmProvider` | stub, openai (anthropic DEFERRED) |

Callers (PipelineDeps, worker-stage-executor, app.ts) depend exclusively on the interface types. New providers can be added without modifying existing code -- textbook Open/Closed.

### 2. Factory -- applied_correctly

**Files:** `packages/core/src/domain/*/index.ts`, `packages/api/src/server/_internal/embedder-selection.ts`, `llm-provider-selection.ts`

15+ `create*` factory functions across the codebase. Two discriminator-based factory selectors (`selectEmbedder`, `selectLlmProvider`) implement a consistent 3-tier resolution: explicit injection > env-based OpenAI > stub fallback. The resolution is shared between the HTTP path (app.ts) and the worker path (worker-stage-executor.ts) via the same helper, preventing the embedder identity drift that would break schema unique indexes.

### 3. Repository -- applied_correctly

**Files:** `packages/api/src/server/store/*.ts`

5 domain aggregates follow an identical structure:
- Interface in `*-store.ts` with domain-language methods
- In-memory implementation in the same file (for tests)
- Postgres implementation in `*-store-pg.ts` (Drizzle ORM)
- Composition root (app.ts `resolve*Repository`) decides implementation

No SQL leaks into handler code. Pure `_mapRow` helpers exported with `_` prefix for direct test access.

### 4. Mediator (Pipeline orchestrator) -- applied_correctly

**Files:** `packages/core/src/domain/pipeline/index.ts`, `ingest.ts`, `stages/*.ts`

`createAnswerPipeline(deps)` is a thin Mediator over 6 injected collaborators. The ingest path delegates to 4 stage closures (parse -> chunk -> embed -> store) that communicate via typed envelopes (`ParsedDoc -> ChunkedDoc -> EmbeddedDoc -> StoreResult`), not through each other. The stages are independently callable by the worker (via `worker-stage-executor.ts`) -- demonstrating the Mediator's value: the same components participate in two different orchestration topologies without modification.

### 5. Observer / Pub-Sub (Webhook delivery) -- applied_correctly

**Files:** `packages/api/src/server/_internal/webhook-enqueuer.ts`, `webhook-delivery-writer.ts`, `webhook-delivery-worker.ts`

Event emission follows clean Pub-Sub: producers call `enqueueWebhookDelivery` with an event type; the enqueuer discovers active endpoints, records deliveries, and enqueues pg-boss jobs. Delivery worker consumes jobs independently. Best-effort semantics: emission failure is logged, never re-thrown.

### 6. Value Object (Domain errors + state machine) -- applied_correctly

**Files:** 7 domain error classes across `packages/core/src/domain/*/types.ts`, `packages/api/src/server/lib/ingest-state-machine.ts`

7 domain error classes share an identical shape (`message + cause + context`). The `IngestStage` and `DocumentStatus` types with their `TRANSITIONS`/`TERMINAL`/`CANCELLABLE` lookup tables act as exhaustive state machine value types.

### 7. Builder -- not suggested (YAGNI)

`CreateAppOptions` has 15 optional properties, but TypeScript's object-literal syntax with optional fields serves well at all 30+ call sites (most pass 1-3 fields). A Builder would add ceremony without value. The project's own Rule of 3 correctly prevents this premature abstraction.

## Patterns NOT Suggested (Two-Signal Rule)

No design pattern suggestions were emitted because no pattern opportunity met the required two-signal minimum. The codebase is in a healthy state where existing patterns are applied consistently and YAGNI prevents premature abstraction.

## Files Inspected

25 files across `packages/core/src/domain/` and `packages/api/src/server/` -- all domain interfaces, pipeline orchestrator, store interfaces/implementations, handler patterns, composition root, worker stage executor, webhook delivery chain, and state machine.
