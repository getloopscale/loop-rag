# Plan SEED: R2.1 Hybrid retrieval (vector + keyword RRF)

> **Version 0.1 SEED — NOT YET IMPLEMENTABLE.** This plan is a SEED stub that records (a) the R1.4 review caveat F-dom-6 (GIN index on `chunks.metadata`) that R2.1 MUST absorb, and (b) the open question #4 (CLAUDE.md — keyword search backend choice: FTS native vs `pg_trgm` vs custom; RRF vs weighted sum combiner) that blocks full implementation. Will be promoted to a real `to-plan` invocation once question #4 is resolved by the project owner.

## Status

**BLOCKED on CLAUDE.md pergunta em aberto #4** (Retrieval híbrido — PRD §RF-011):
- Keyword backend: FTS nativo do Postgres? `pg_trgm`? Implementação custom?
- Score combination: RRF (Reciprocal Rank Fusion)? Weighted sum? Other?
- Index strategy on `chunks.text`: `tsvector` GIN? `pg_trgm` GIN?

## Pre-absorbed R1.4 review caveats

### F-dom-6 (MAJOR — deferred from R1.4 to here)

- **Issue:** No GIN index on `chunks.metadata` JSONB column. R1.4's PRE-FILTER strategy composes `WHERE metadata->>$N::text = $M` predicates that will seq-scan once corpus grows beyond ~10k chunks.
- **Fix when R2.1 ships:** Add migration with `CREATE INDEX IF NOT EXISTS "chunks_metadata_gin" ON "chunks" USING gin (metadata jsonb_path_ops);` — covers `?`/`?&`/`?|`/`@>` operators which compose to the `->>` access pattern at planner-time.
- **Source:** `.claude/knowledge-base/reviews/r1-4-retrievers-review-2026-06-03.md § F-dom-6`
- **Trigger:** R2.1 must add this BEFORE shipping hybrid retrieval (any production corpus large enough to benefit from hybrid will also benefit from the GIN index).

## Provisional scope (to be refined post-question-#4)

- `src/retrievers/hybrid-retriever.ts` — combines vector + keyword retrieval; same `Retriever` interface (LSP per R1.4 ADR D1)
- `src/retrievers/keyword-retriever.ts` — FTS or `pg_trgm` based (TBD)
- New `tsvector` column on `chunks` (if FTS chosen) — schema migration
- GIN indexes on `chunks.text` (FTS or trigram) + `chunks.metadata` (jsonb_path_ops) — schema migration
- Score combiner module (RRF or weighted) — `_internal/score-combiner.ts`

## Triggers for promotion to real plan

1. Project owner resolves CLAUDE.md pergunta em aberto #4 (FTS vs pg_trgm vs custom; RRF vs weighted)
2. Trigger sequence: `/discover-plan r2-1-hybrid-retrieval` → discover-execute → confidence → `/to-plan r2-1-hybrid-retrieval` → edge-case-plan → deps-audit → plan-confidence → implement → dogfood-validate → review

## Provisional dogfood gate (per CLAUDE.md Roadmap)

`hybrid_recall_at_5 - vector_recall_at_5 > 0.05` — 5 pontos de recall@5 mensuráveis a mais que vector-only contra `tests/integration/retrievers/fixtures/rare-terms.json` (a ser criado).

## R1.4.x.1 breaking change to absorb (added 2026-06-03)

`composeFilter` signature changed in R1.4.x.1 (released as tag rc.6 post-merge):

- **BEFORE:** `composeFilter(filter: MetadataFilter | undefined, paramOffset: number): ComposedFilter` where `ComposedFilter = { where: string; params: unknown[] }`
- **AFTER:** `composeFilter(filter: MetadataFilter | undefined, builder: ParamBuilder): ComposedFilter` where `ComposedFilter = { where: string }` (params live in the builder)
- `ParamBuilder` is now PUBLIC; import from `@usetheo/rag/retrievers`

The hybrid retriever will need composer access AND keyword-search SQL composition. Both should share the SAME `ParamBuilder` instance so the `$N` placeholders chain correctly:

```ts
import { ParamBuilder, composeFilter } from '@usetheo/rag/retrievers';
const builder = new ParamBuilder();
const vecPh = builder.bind(pgvectorToSql(vec));        // $1
const queryPh = builder.bind(params.query);            // $2 for keyword query
const { where } = composeFilter(params.filter, builder); // $3, $4, ...
```

Also: composer emits SQL fragments hardcoding the `c.` alias for `chunks`. R2.1 must alias `chunks AS c` in its hybrid SQL.

When this SEED is promoted to a real plan via `/to-plan`, refresh any pseudo-code that referenced the legacy `paramOffset` API.
