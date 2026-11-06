# Contributing to TheoRag (`@usetheo/rag`)

Notes for human contributors and downstream maintainers. The full cycle-based engineering contract lives in the rules under [`.claude/rules/`](./.claude/rules/). This file documents only what a contributor needs to know hands-on.

## pgvector index DDL — drizzle-kit limitation

`drizzle-kit push` does NOT natively emit pgvector index DDL (HNSW, IVFFlat). The HNSW index `embeddings_vector_hnsw` is declared as a manual `CREATE INDEX IF NOT EXISTS` appended to the migration SQL at [`src/vectorstore/migrations/0000_striped_bloodstorm.sql`](packages/core/src/infrastructure/db/migrations/0000_striped_bloodstorm.sql) (lines 92-93).

A test environment whose schema came from `drizzle-kit push` (not a supported schema path — use `pnpm --filter @usetheo/rag-api run migrate`) ends up WITHOUT the HNSW index because drizzle-kit's diff engine cannot read or emit `USING hnsw (vector vector_cosine_ops)`. Tests that depend on planner HNSW selection (notably the `integration_uses_hnsw_index_under_seqscan_off` scenario in `packages/core/tests/integration/retrievers/vector-retriever.integration.test.ts`) MUST call the helper `ensureHnswIndex(pool)` from [`packages/core/tests/integration/_helpers/db.ts`](./packages/core/tests/integration/_helpers/db.ts) before seeding:

```ts
import { ensureHnswIndex } from '../_helpers/db.js';

// In your integration test before the corpus is seeded:
await ensureHnswIndex(pool);
```

The helper executes `CREATE INDEX IF NOT EXISTS embeddings_vector_hnsw ON embeddings USING hnsw (vector vector_cosine_ops)`. Idempotent, cheap, and isolated to test infrastructure — it does NOT modify the production schema flow.

Reference: the `r1-4-x-2-hnsw-test-hardening` blueprint § Coverage Corner 3 — Tools, plus its ADR D4 (both retired from the knowledge base).

Future: if drizzle-kit grows native pgvector support, this helper becomes dead code and we delete it (and update this section).
