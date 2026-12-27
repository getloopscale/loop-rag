# Contributing to LoopScaleRag (`looprag`)

Notes for human contributors and downstream maintainers. The full cycle-based engineering contract lives in the rules under [`.claude/rules/`](./.claude/rules/). This file documents only what a contributor needs to know hands-on.

## pgvector index DDL — drizzle-kit limitation

`drizzle-kit push` does NOT natively emit pgvector index DDL (HNSW, IVFFlat). The table `passage_vectors`, its partitions, the trigger that fills it and its HNSW index `passage_vectors_nearest` are written by hand in the migration [`0041_passage_vectors.sql`](packages/core/src/infrastructure/db/migrations/0041_passage_vectors.sql).

A test environment whose schema came from `drizzle-kit push` (not a supported schema path; use `pnpm --filter looprag-api run migrate`) ends up without them. A test that loads many rows drops the index, loads them, and builds it again with `ensureHnswIndex(pool)` from [`packages/core/tests/integration/_helpers/db.ts`](./packages/core/tests/integration/_helpers/db.ts), which is much faster than adding the rows to the index one by one:

```ts
import { ensureHnswIndex } from '../_helpers/db.js';

await pool.query('DROP INDEX passage_vectors_nearest');
// ... load the rows ...
await ensureHnswIndex(pool);
```
