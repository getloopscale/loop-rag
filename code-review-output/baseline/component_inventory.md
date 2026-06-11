# Component Inventory -- theo-rag

**Total components registered:** 14
**Total LOC (TypeScript):** 18,713

## Components

| # | Name | Kind | Path | LOC | Description |
|---|------|------|------|-----|-------------|
| 1 | contract-layer | layer | packages/core/src/contract/ | 2,000 | TypeScript interfaces and type definitions for all RAG pipeline stages |
| 2 | domain/loaders | module | packages/core/src/domain/loaders/ | 569 | Document loader implementations for different content types |
| 3 | domain/chunkers | module | packages/core/src/domain/chunkers/ | 670 | Text chunking strategies for splitting documents |
| 4 | domain/embedders | module | packages/core/src/domain/embedders/ | 896 | Embedding providers converting text to vectors |
| 5 | domain/retrievers | module | packages/core/src/domain/retrievers/ | 1,158 | Vector similarity search and retrieval strategies |
| 6 | domain/rerankers | module | packages/core/src/domain/rerankers/ | 248 | Result reranking for improved retrieval quality |
| 7 | domain/llm-providers | module | packages/core/src/domain/llm-providers/ | 729 | LLM provider adapters (OpenAI, Anthropic, etc.) |
| 8 | domain/pipeline | module | packages/core/src/domain/pipeline/ | 2,496 | RAG pipeline orchestration composing all stages |
| 9 | infrastructure/db | module | packages/core/src/infrastructure/db/ | 278 | PostgreSQL + pgvector schema, migrations, vectorstore |
| 10 | api/server | service | packages/api/src/server/ | 7,115 | Hono REST API with routes, handlers, middleware, auth, store |
| 11 | api/worker | service | packages/api/src/worker.ts | 747 | pg-boss async job processor with stage executor |
| 12 | api/dogfood | module | packages/api/dogfood/ | 1,622 | End-to-end dogfood test scenarios |
| 13 | api/server-entrypoint | entrypoint | packages/api/src/server.ts | 184 | Main server bootstrap |
| 14 | core/index | entrypoint | packages/core/src/index.ts | 1 | Public barrel export for @usetheo/rag |

## LOC Distribution

```
api/server          7,115  ########################################
domain/pipeline     2,496  ##############
contract-layer      2,000  ###########
api/dogfood         1,622  #########
domain/retrievers   1,158  ######
domain/embedders      896  #####
api/worker            747  ####
domain/llm-providers  729  ####
domain/chunkers       670  ####
domain/loaders        569  ###
infrastructure/db     278  ##
domain/rerankers      248  #
api/server-entrypoint 184  #
core/index              1  .
```

## Observations

- The API server (`api/server`) is by far the largest component at 7,115 LOC -- warrants close review for SRP concerns.
- The pipeline orchestration (`domain/pipeline`) at 2,496 LOC is the second largest domain module -- complexity hotspot.
- The contract layer at 2,000 LOC is substantial, indicating a thorough interface-first design approach.
- Infrastructure/db is lean at 278 LOC, suggesting most vectorstore logic may live in the contract or domain layers.
- Rerankers is the smallest domain module at 248 LOC.
