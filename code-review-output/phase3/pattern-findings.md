# Phase 3 — Design Pattern Findings

**Agent:** pattern-suggester
**Date:** 2026-06-10
**Scope:** `packages/core/src/` and `packages/api/src/`

## Summary

| Pattern | Verdict | Severity |
|---|---|---|
| Strategy / DIP interfaces | applied_correctly | low |
| Factory functions | applied_correctly | low |
| Repository | applied_correctly | low |
| Builder (ParamBuilder) | applied_correctly | medium |
| Observer / Pub-Sub (webhooks) | applied_correctly | medium |

**Findings:** 5
**Files inspected:** 27

## Finding 1 — Strategy / DIP interfaces (applied_correctly)

**Severity:** low | **Blocking:** no

Six domain interfaces define behavioral contracts consumed by the pipeline factory:

- `Embedder` (`embedders/types.ts:34`) — 2 impls (stub + OpenAI)
- `Retriever` (`retrievers/types.ts:24`) — 3 impls (vector + keyword + hybrid)
- `Reranker` (`rerankers/types.ts:28`) — 2 impls (stub + local cross-encoder)
- `LlmProvider` (`llm-providers/types.ts:69`) — 2 impls (stub + OpenAI)
- `Loader<TIn>` (`loaders/types.ts:37`) — 4 impls (PDF + MD + HTML + TXT)
- `Chunker<TIn>` (`chunkers/types.ts:69`) — 2 impls (recursive + heading-aware)

All consumed via `PipelineDeps` (`pipeline/types.ts:34`) with constructor injection. New providers can be added without modifying the pipeline. Textbook Strategy/DIP.

## Finding 2 — Factory functions (applied_correctly)

**Severity:** low | **Blocking:** no

Every pipeline component uses factory functions (`create*`) that encapsulate construction with eager validation. The composition root in `app.ts:170-277` resolves all deps via `selectEmbedder`/`selectLlmProvider`/`resolve*Repository` factories with test-seam overrides via `CreateAppOptions`.

Key factory: `createAnswerPipeline` (`pipeline/index.ts:24`) validates 6 required deps and embedder identity fields at construction time (fail-fast).

The 2-arm selection in `selectEmbedder`/`selectLlmProvider` (explicit > OpenAI > stub) is a simple conditional, not a Strategy-level dispatch, which is appropriate for the current 2-provider set (YAGNI).

## Finding 3 — Repository (applied_correctly)

**Severity:** low | **Blocking:** no

Five repository interfaces with dual in-memory + Postgres implementations:

| Repository | Interface | Methods | Files |
|---|---|---|---|
| Collections | `CollectionsRepository` | 5 | `collections-store.ts:40` + `-pg.ts` |
| Documents | `DocumentsRepository` | 8 | `documents-store.ts:56` + `-pg.ts` |
| Chunks | `ChunksRepository` | 3 | `chunks-store.ts:35` + `-pg.ts` |
| WebhookEndpoints | `WebhookEndpointsRepository` | 12 | `webhook-endpoints-store.ts:110` + `-pg.ts` |
| Checkpoints | `CheckpointsRepository` | 3 | `checkpoints-store-pg.ts:34` |

SQL/ORM queries are fully encapsulated in `-pg.ts` files; no SQL leaks into handlers. Composition root resolves via `resolve*Repository` helpers (`app.ts:143-168`) based on pool presence.

## Finding 4 — Builder / ParamBuilder (applied_correctly)

**Severity:** medium | **Blocking:** no

`ParamBuilder` (`retrievers/_internal/param-builder.ts:33`) is a minimal builder for SQL placeholder numbering coordination between `vector-retriever.ts` and `filter-composer.ts`. Two methods: `bind(value): string` returning `$N` placeholder, `getParams(): unknown[]` returning defensive copy.

It replaced a problematic dual-builder + replay pattern (flagged as F-3/F-10/M-1 in earlier review). While minimal, it genuinely solves the shared mutable placeholder counter coordination problem. Lean design aligns with KISS/YAGNI.

## Finding 5 — Observer / Pub-Sub via webhooks (applied_correctly)

**Severity:** medium | **Blocking:** no

The webhook subsystem implements fire-and-forget Pub/Sub:

1. **Producers:** Collection handlers emit `collection.*` events; worker emits `document.status_changed` via `WebhookDeliveryWriter`.
2. **Subscriber registry:** `WebhookEndpointsRepository.listActive()` returns active endpoints.
3. **Fan-out:** `enqueueWebhookDelivery` (`webhook-enqueuer.ts:35`) iterates endpoints, records delivery, enqueues pg-boss job per endpoint.
4. **Delivery:** `createWebhookDeliveryHandler` (`webhook-delivery-worker.ts:66`) signs payload via HMAC, classifies retriability (2xx=delivered, 4xx/3xx=DLQ, 5xx=retry).

Adding a new event type requires only adding a new emit call -- the delivery pipeline is unchanged. Best-effort: enqueue failures are logged, never re-thrown.

## Patterns NOT found (and why that is correct)

- **Mediator:** Not applicable. The composition root (`app.ts`) wires dependencies but components do not interact through it at runtime. No central hub mediating peer-to-peer communication.
- **Value Object:** Domain types use Zod schemas for validation (IdSchema, ScoredChunkSchema, WebhookPayloadSchema) rather than custom value object classes. This is idiomatic TypeScript and avoids unnecessary class ceremony.
- **Misapplied patterns:** No pattern names are used in the codebase without matching structural shape. All named patterns (Factory, Repository, Strategy/DIP) have correct structural implementations.
