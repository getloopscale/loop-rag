URL: https://github.com/drizzle-team/drizzle-orm
Fetched: 2026-06-03 via gh api repos/drizzle-team/drizzle-orm
---
name: drizzle-orm
stars: 34658
license: Apache-2.0
updated: 2026-06-03T16:36:32Z
description: ORM
---
pgvector support lives at `drizzle-orm/pg-core/columns/vector_extension/`:
- vector.ts — `vector()` column factory + `PgVector` class
- halfvec.ts — half-precision vector
- sparsevec.ts — sparse vector
- bit.ts — binary vector

LoopScaleRag R0.2 already uses Drizzle 0.45 with `customType` wrapping `vector('vector')` (src/vectorstore/schema.ts).
