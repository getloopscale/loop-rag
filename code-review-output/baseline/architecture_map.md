# Architecture Map -- theo-rag

**Type:** TypeScript pnpm monorepo (library + application = hybrid)
**Packages:** 2 (`@usetheo/rag` core library, `@usetheo/rag-api` REST server)
**Runtime:** Node.js / Bun
**Total inventoried files:** 369

## High-Level Architecture

```
+-------------------------------------------------------+
|                  @usetheo/rag-api                      |
|  (packages/api)                                        |
|                                                        |
|  +------------------+   +---------------------------+  |
|  |  Hono REST Server|   |  pg-boss Worker           |  |
|  |  (server/)       |   |  (worker.ts +             |  |
|  |   routes         |   |   worker-stage-executor.ts)|  |
|  |   handlers       |   +---------------------------+  |
|  |   middleware      |                                  |
|  |   auth            |   +---------------------------+  |
|  |   store           |   |  Dogfood E2E Scenarios    |  |
|  +------------------+   |  (dogfood/)                |  |
|                          +---------------------------+  |
+-------------------------+-------------------------------+
                          |
                    depends on
                          |
+-------------------------v-------------------------------+
|                  @usetheo/rag                           |
|  (packages/core)                                        |
|                                                        |
|  +--------------------------------------------------+  |
|  |  Contract Layer (contract/)                       |  |
|  |  Interfaces & types for all pipeline stages       |  |
|  +--------------------------------------------------+  |
|                                                        |
|  +--------------------------------------------------+  |
|  |  Domain Layer (domain/)                           |  |
|  |                                                   |  |
|  |  loaders -> chunkers -> embedders                 |  |
|  |                           |                       |  |
|  |                     vectorstore                   |  |
|  |                           |                       |  |
|  |                     retrievers -> rerankers       |  |
|  |                           |                       |  |
|  |                     llm-providers                 |  |
|  |                           |                       |  |
|  |                     pipeline (orchestration)      |  |
|  +--------------------------------------------------+  |
|                                                        |
|  +--------------------------------------------------+  |
|  |  Infrastructure Layer (infrastructure/db/)        |  |
|  |  PostgreSQL + pgvector: schema, migrations        |  |
|  +--------------------------------------------------+  |
+--------------------------------------------------------+
```

## Data Flow

1. **Ingestion path:** Document -> Loader -> Chunker -> Embedder -> VectorStore (write)
2. **Query path:** Query -> Embedder -> Retriever (VectorStore read) -> Reranker -> LLM Provider -> Response
3. **API layer:** HTTP request -> Hono handler -> Pipeline orchestration (sync or pg-boss job)

## Key Architectural Decisions

- **Contract-first design:** All pipeline stages defined as TypeScript interfaces in `contract/`
- **Strategy pattern:** Each stage (loader, chunker, embedder, etc.) has multiple swappable implementations
- **Async job processing:** Heavy pipeline work offloaded to pg-boss worker for non-blocking API responses
- **pgvector:** PostgreSQL extension for vector similarity search (no external vector DB dependency)

## Package Boundaries

| Package | Role | Entry Point |
|---------|------|-------------|
| `@usetheo/rag` | Core library | `packages/core/src/index.ts` |
| `@usetheo/rag-api` | REST API + Worker | `packages/api/src/server.ts` |
