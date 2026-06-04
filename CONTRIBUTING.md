# Contributing to LoopScaleRag (`looprag`)

Notes for human contributors and downstream maintainers. The full cycle-based engineering contract lives in [`CLAUDE.md`](./CLAUDE.md) and the rules under [`.claude/rules/`](./.claude/rules/). This file documents only what a contributor needs to know hands-on.

## pgvector index DDL — drizzle-kit limitation

`drizzle-kit push` does NOT natively emit pgvector index DDL (HNSW, IVFFlat). The HNSW index `embeddings_vector_hnsw` is declared as a manual `CREATE INDEX IF NOT EXISTS` appended to the migration SQL at [`src/vectorstore/migrations/0000_striped_bloodstorm.sql`](./src/vectorstore/migrations/0000_striped_bloodstorm.sql) (lines 92-93).

A fresh test environment that applies the schema via `npm run db:push` ends up WITHOUT the HNSW index because drizzle-kit's diff engine cannot read or emit `USING hnsw (vector vector_cosine_ops)`. Tests that depend on planner HNSW selection (notably the `integration_uses_hnsw_index_under_seqscan_off` scenario in `tests/integration/retrievers/vector-retriever.integration.test.ts`) MUST call the helper `ensureHnswIndex(pool)` from [`tests/integration/_helpers/db.ts`](./tests/integration/_helpers/db.ts) before seeding:

```ts
import { ensureHnswIndex } from '../_helpers/db.js';

// In your integration test before the corpus is seeded:
await ensureHnswIndex(pool);
```

The helper executes `CREATE INDEX IF NOT EXISTS embeddings_vector_hnsw ON embeddings USING hnsw (vector vector_cosine_ops)`. Idempotent, cheap, and isolated to test infrastructure — it does NOT modify the production schema flow.

Reference: [`.claude/knowledge-base/discoveries/blueprints/r1-4-x-2-hnsw-test-hardening-blueprint.md`](./.claude/knowledge-base/discoveries/blueprints/r1-4-x-2-hnsw-test-hardening-blueprint.md) § Coverage Corner 3 — Tools, plus ADR D4 in [`.claude/knowledge-base/plans/r1-4-x-2-hnsw-test-hardening-plan.md`](./.claude/knowledge-base/plans/r1-4-x-2-hnsw-test-hardening-plan.md).

Future: if drizzle-kit grows native pgvector support, this helper becomes dead code and we delete it (and update this section).
