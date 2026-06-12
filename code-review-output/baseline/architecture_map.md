# LoopScaleRag Architecture Map

## Overview

LoopScaleRag is an open-source RAG (Retrieval-Augmented Generation) infrastructure
built as a TypeScript monorepo using pnpm workspaces. It delivers a programmatic
pipeline: loader -> chunker -> embedder -> vectorstore -> retriever -> LLM -> answer
with citations, anchored on PostgreSQL + pgvector.

**Target kind:** `hybrid` (library + application)

- `looprag` (`packages/core/`) -- pure pipeline library
- `looprag-api` (`packages/api/`) -- REST server distribution surface

## Technology Stack

| Layer | Technology |
|---|---|
| Language | TypeScript 5.4+, ESM, Node >= 20 |
| Workspace | pnpm 10+ workspaces |
| HTTP framework | Hono + @hono/zod-openapi |
| Database | PostgreSQL + pgvector (via Drizzle ORM) |
| Queue | pg-boss (co-located in Postgres) |
| Validation | Zod 3.25 |
| IDs | @paralleldrive/cuid2 with prefixed IdSchema |
| Embeddings | OpenAI text-embedding-3-small (default), stub for CI |
| LLM | OpenAI (default), stub for CI |
| Reranking | @huggingface/transformers cross-encoder (local) |
| Tokenizer | tiktoken WASM (cl100k_base) |
| Test | Vitest 4 (contract / integration / e2e configs) |
| Container | ankane/pgvector:v0.5.1 via docker-compose |

## Layered Architecture

```
                    REST Clients / SDK
                         |
              +----------+-----------+
              |  looprag-api    |   (packages/api/)
              |  Hono HTTP Server    |
              +------+-------+-------+
                     |       |
            +--------+   +---+--------+
            | Handlers|   |   Worker   |  (async ingest via pg-boss)
            +--------+   +---+--------+
                     |       |
              +------+-------+-------+
              |   Composition Root   |  (app.ts / worker.ts / worker-stage-executor.ts)
              |   DI wiring point    |
              +---------+------------+
                        |
              +---------+------------+
              |  looprag (core) |   (packages/core/)
              +------+-------+-------+
              |      |       |       |
         +----+  +---+  +---+  +----+
         |Loaders|Chunkers|Embedders|Retrievers|
         +-------+-------+--------+-----------+
              |      |       |       |
         +----+  +---+  +---+  +----+
         |Rerankers|Pipeline|LLM Providers|
         +---------+--------+-------------+
                        |
              +---------+------------+
              | Infrastructure / DB  |  (Drizzle schema + pgvector)
              +----------------------+
                        |
              +---------+------------+
              |    PostgreSQL +      |
              |    pgvector          |
              +----------------------+
```

## Entry Points

1. **API Server** (`packages/api/src/server.ts`): Boots Hono via @hono/node-server.
   Resolves Pool + pg-boss queue, wires webhook delivery worker, serves on PORT
   (default 8787). Requires LOOPKNOWLEDGE_ACK_NO_AUTH=1 to boot (fail-closed posture
   until auth is fully wired).

2. **Ingest Worker** (`packages/api/src/worker.ts`): Separate process. Boots
   pg-boss consumer for `ingest_document` jobs. Per-stage execution (parsing ->
   embedding -> storing) with checkpoint persistence. Graceful drain on SIGTERM.

3. **Core Library** (`packages/core/src/index.ts`): Re-exports contract layer.
   Pipeline consumed programmatically via `createAnswerPipeline(deps)`.

## Data Flow

### Ingest Flow (async)

```
POST /v1/documents/raw  -->  Handler validates + SHA256 dedupe
                         -->  Enqueues ingest_document via pg-boss
                         -->  Worker picks up job
                         -->  parseStage (loader: TXT/PDF/MD/HTML)
                         -->  chunkStage (recursive-character + heading-aware)
                         -->  embedStage (OpenAI or stub, token-bucket gated)
                         -->  storeStage (Postgres + pgvector)
                         -->  Status: pending -> processing -> ready/failed
```

### Query/Answer Flow (sync)

```
POST /v1/retrievals     -->  Handler resolves embedder + retriever
                         -->  Vector search (cosine + HNSW) + optional keyword
                         -->  Optional reranking
                         -->  Returns scored chunks

POST /v1/answers        -->  Handler resolves pipeline
                         -->  Retrieval + LLM generation
                         -->  Citation extraction
                         -->  Returns answer with sources
```

### Webhook Flow

```
Status transitions      -->  webhook_deliveries table seeded
                         -->  pg-boss WEBHOOK_DELIVERY job enqueued
                         -->  Delivery worker: fetch endpoint, HMAC sign, POST
                         -->  Retry with DLQ on failure
```

## Database Schema (8 tables)

| Table | Purpose |
|---|---|
| collections | Document collections with quotas |
| documents | Document metadata, status, SHA256 |
| chunks | Text chunks with metadata |
| embeddings | Vector embeddings (1536-dim pgvector) |
| document_checkpoints | Per-stage checkpoint for retry |
| collection_quotas | Async ingest budgets |
| webhook_endpoints | Webhook subscription config |
| webhook_deliveries | Delivery audit trail |

## Key Design Decisions

- **DIP everywhere**: Loaders, Chunkers, Embedders, Retrievers, Rerankers,
  LlmProviders all follow the interface pattern. Domain defines contracts;
  infrastructure implements them.
- **Fail-fast posture**: Server refuses to boot without LOOPKNOWLEDGE_ACK_NO_AUTH=1.
  Worker fails fast on invalid env vars. Pipeline rejects partial construction.
- **Graceful drain**: Both server and worker share setupGracefulDrain helper.
  Drain order: HTTP -> queue -> pool.
- **Composition root at top**: All wiring happens in server.ts, worker.ts, and
  app.ts. Domain modules are pure.
- **In-memory fallback**: When LOOPKNOWLEDGE_PG_URI is absent, repos use in-memory
  implementations (dev/test convenience).

## Package Boundaries

- `packages/core/` has zero dependency on `packages/api/`
- `packages/api/` imports from `looprag/*` subpath exports
- No circular dependencies
- Subpath exports per domain: `./contract/*`, `./loaders`, `./chunkers`,
  `./embedders`, `./retrievers`, `./rerankers`, `./llm-providers`, `./pipeline`
