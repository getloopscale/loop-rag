# Component Inventory -- LoopScaleRag

**Date:** 2026-06-11
**Total components registered:** 25
**Total active files:** 306
**Total LOC (active, non-excluded):** 32,257

## Summary by Package

| Package | Production LOC | Test LOC | Files |
|---|---|---|---|
| `packages/core/` (lib) | 6,842 | 8,243 | 186 |
| `packages/api/` (server) | 6,849 | 6,097 | 108 |
| Root config + scripts | 984 | 0 | 12 |

## Components

### Entry Points

| # | Name | Kind | Path | LOC | Description |
|---|------|------|------|-----|-------------|
| 1 | api-server-entrypoint | entrypoint | packages/api/src/server.ts | 184 | Node HTTP server -- boots Hono, wires Pool + pg-boss + webhook delivery + graceful drain |
| 2 | api-worker-entrypoint | entrypoint | packages/api/src/worker.ts | 529 | Async ingest worker -- boots pg-boss consumer, per-stage execution with checkpoints |
| 3 | core-index | entrypoint | packages/core/src/index.ts | 1 | Public barrel re-exporting contract layer |

### API Layer (packages/api/)

| # | Name | Kind | Path | Prod LOC | Test LOC | Files |
|---|------|------|------|----------|----------|-------|
| 4 | api-app-factory | service | packages/api/src/server/app.ts | 294 | -- | 1 |
| 5 | api-handlers | layer | packages/api/src/server/handlers/ | 1,556 | 0 | 9 |
| 6 | api-stores | layer | packages/api/src/server/store/ | 1,528 | 536 | 14 |
| 7 | api-auth | module | packages/api/src/server/auth/ | 126 | 58 | 4 |
| 8 | api-middleware | module | packages/api/src/server/middleware/ | 98 | 43 | 2 |
| 9 | api-lib | module | packages/api/src/server/lib/ | 830 | 765 | 17 |
| 10 | api-internal | module | packages/api/src/server/_internal/ | 592 | 765 | 14 |
| 11 | api-worker-stage-executor | function | packages/api/src/worker-stage-executor.ts | 219 | -- | 1 |

### Core Library (packages/core/)

| # | Name | Kind | Path | Prod LOC | Test LOC | Files |
|---|------|------|------|----------|----------|-------|
| 12 | core-contract | layer | packages/core/src/contract/ | 1,010 | 996 | 48 |
| 13 | core-loaders | module | packages/core/src/domain/loaders/ | 391 | 178 | 10 |
| 14 | core-chunkers | module | packages/core/src/domain/chunkers/ | 583 | 87 | 7 |
| 15 | core-embedders | module | packages/core/src/domain/embedders/ | 609 | 287 | 10 |
| 16 | core-retrievers | module | packages/core/src/domain/retrievers/ | 819 | 340 | 13 |
| 17 | core-rerankers | module | packages/core/src/domain/rerankers/ | 176 | 72 | 5 |
| 18 | core-llm-providers | module | packages/core/src/domain/llm-providers/ | 373 | 337 | 8 |
| 19 | core-pipeline | service | packages/core/src/domain/pipeline/ | 1,125 | 1,372 | 28 |
| 20 | core-infrastructure-db | module | packages/core/src/infrastructure/db/ | 1,755 | 27 | 6 |

### Test Infrastructure

| # | Name | Kind | Path | LOC | Suites |
|---|------|------|------|-----|--------|
| 21 | api-contract-tests | module | packages/api/tests/contract/ | 2,430 | 12 |
| 22 | api-integration-tests | module | packages/api/tests/integration/ | 1,671 | 11 |
| 23 | core-integration-tests | module | packages/core/tests/integration/ | 4,947 | 42 |
| 24 | api-dogfood | module | packages/api/dogfood/ | 1,622 | 7 |
| 25 | root-config | module | . (root) | ~100 | -- |

## LOC Distribution (Production Code Only)

```
api-stores           1,528  ###########################
api-handlers         1,556  ############################
core-infrastructure  1,755  ###############################
core-pipeline        1,125  ####################
core-contract        1,010  ##################
api-lib                830  ###############
core-retrievers        819  ##############
core-embedders         609  ###########
core-chunkers          583  ##########
api-internal           592  ##########
core-loaders           391  #######
core-llm-providers     373  #######
api-app-factory        294  #####
api-worker-stage-exec  219  ####
api-server-entry       184  ###
core-rerankers         176  ###
api-auth               126  ##
api-middleware          98   ##
```

## Test LOC Distribution

```
core-integration    4,947  ########################################
api-contract        2,430  ####################
api-integration     1,671  ##############
api-dogfood         1,622  #############
core-pipeline-tests 1,372  ###########
core-contract-tests   996  ########
api-lib-tests         765  ######
api-internal-tests    765  ######
api-stores-tests      536  ####
core-retrievers       340  ###
core-llm-providers    337  ###
core-embedders        287  ##
core-loaders          178  #
core-chunkers          87  #
core-rerankers         72  #
```

## Observations

1. **Healthy test-to-production ratio.** Test LOC (14,340) is roughly equal to
   production LOC (13,691) across both packages. Integration test coverage is
   substantial.

2. **Core infrastructure is large** (1,755 LOC) -- this is the Drizzle ORM schema
   with 8 tables, multiple partial unique indexes, CHECK constraints, and pgvector
   custom type. Well-structured but a complexity hotspot for schema migrations.

3. **API handlers have zero co-located tests** -- all testing happens in the
   contract/ and integration/ test directories. This is intentional (test-by-
   behavior, not by module).

4. **Pipeline is the central orchestration service** with the most test coverage
   relative to its size (1:1.2 prod:test ratio).

5. **Webhook subsystem** is spread across api-internal (signing, sending, delivery
   worker, enqueuer, writer) with 592 production LOC. Worth reviewing as a
   cohesive unit.

6. **DIP pattern is consistently applied** -- every domain module in core/ follows
   the interface + implementation pattern with DI-ready factories.
