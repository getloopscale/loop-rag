# Plan: r2-1-hybrid-retrieval — FTS nativo + keyword retriever + hybrid RRF

> **Version 1.0** — adds `tsvector` column to `chunks` table + GIN index, `createKeywordRetriever` (Postgres FTS via `to_tsquery` + `ts_rank`), and `createHybridRetriever` (vector + keyword combined via Reciprocal Rank Fusion). Resolves question #4. Gate: `hybrid_recall_at_5 − vector_recall_at_5 > 0.05` em 20 queries gold (deferred to integration test with real Postgres).

## Goal

> "Enable `@usetheo/rag` consumers to use `strategy: 'keyword'` or `strategy: 'hybrid'` in `RetrieveParams` so that hybrid retrieval produces measurably better recall than vector-only, measured by contract tests returning GREEN with ≥ 10 assertions covering: keyword-only retrieval returns FTS matches, hybrid combines vector+keyword via RRF, rerank_score unchanged, filter composition works with both strategies, empty results handled."

## Objective

- [ ] `strategy: 'keyword'` returns FTS-matched chunks scored by `ts_rank`
- [ ] `strategy: 'hybrid'` combines vector + keyword via RRF
- [ ] `tsvector` column + GIN index on `chunks` table
- [ ] Filter composition works with keyword and hybrid strategies
- [ ] Empty FTS results handled gracefully (hybrid falls back to vector-only)
- [ ] All existing retriever tests still pass

## Context

Current state: `createVectorRetriever` is the only retriever impl. `RetrievalStrategySchema` already declares `'vector' | 'keyword' | 'hybrid'` but non-vector strategies throw `RetrieverError`. `chunks` table has no `tsvector` column. Postgres FTS is built-in (no extension needed). RRF is parameter-free: `1/(k+rank)` with `k=60`.

### Project rules consulted

- **Unbreakable Rule 9** — Postgres FTS is built-in; no external search engine (Elasticsearch/Meilisearch)
- **Unbreakable Rule 11 (YAGNI)** — no BM25 custom scoring; `ts_rank` is sufficient for v1
- `.claude/rules/architecture.md § 2 (DIP)` — all retrievers return `Retriever` interface

## Baseline Context

### Files that will be touched

| File | LoC today | Why | Invariants |
|---|---|---|---|
| `packages/rag/src/vectorstore/schema.ts` | ~245 | Add `text_search tsvector` column + GIN index to `chunks` | LoC ≤ 260 |
| `packages/rag/src/vectorstore/migrations/` | — | Migration SQL for tsvector column + trigger | NEW |
| `packages/rag/src/retrievers/keyword-retriever.ts` (NEW) | 0 | FTS retriever | ≤ 80 LoC |
| `packages/rag/src/retrievers/hybrid-retriever.ts` (NEW) | 0 | RRF combiner | ≤ 60 LoC |
| `packages/rag/src/retrievers/index.ts` | ~30 | Export new retrievers | LoC ≤ 40 |
| `packages/rag/src/retrievers/__tests__/` | — | Contract tests | NEW |
| `CHANGELOG.md` | — | Entry | — |

## ADRs

### D1 — Postgres FTS nativo (`tsvector` + `ts_rank`)

**Decision:** Add `text_search tsvector GENERATED ALWAYS AS (to_tsvector('english', text)) STORED` column to `chunks` table + GIN index. Query via `to_tsquery('english', query) @@ text_search` + `ts_rank(text_search, query)`.

**Rationale:** Built-in Postgres, no extension needed (pgvector is already the only required extension). `ts_rank` is good enough for v1. BM25 would require `pg_trgm` or custom scoring — YAGNI.

**Alternatives rejected:**
- `pg_trgm` trigram: rejected — fuzzy matching, not semantic keyword search
- Elasticsearch: rejected — external dep, ops complexity (Rule 9)
- Custom BM25: rejected — YAGNI, `ts_rank` sufficient

### D2 — RRF (Reciprocal Rank Fusion) for hybrid scoring

**Decision:** `createHybridRetriever` runs vector + keyword in parallel, combines via RRF: `score = 1/(k + rank_vector) + 1/(k + rank_keyword)` with `k=60` (standard constant). Deduplicates by chunk ID. Sorts by combined score desc.

**Rationale:** RRF is parameter-free (no weight tuning), simple to implement, and dominant in the literature for hybrid search. Weighted linear combination requires tuning and is more fragile.

**Alternatives rejected:**
- Weighted linear: rejected — requires weight tuning per domain
- Convex combination: rejected — same problem as weighted

### D3 — Generated column vs trigger for tsvector

**Decision:** Use `GENERATED ALWAYS AS ... STORED` (Postgres 12+). No trigger needed.

**Rationale:** Simpler, declarative, automatic on INSERT/UPDATE. Trigger requires explicit management. Generated columns are supported since Postgres 12; our minimum is Postgres 14 (pgvector requirement).

**Alternatives rejected:**
- Trigger-based: rejected — more code, manual lifecycle, same result
- Application-level: rejected — fragile, easy to forget on UPDATE

### D4 — Wiring triad pillar (c) DEFERRED

**Decision:** Consistent with prior slices (rc.13-21).

**Alternatives rejected:**
- (none — deferred by convention)

## Dependency Graph

```
T1.1 (migration: tsvector column + GIN index)
  ↓
T1.2 (schema.ts: add text_search column definition)
  ↓
T2.1 (createKeywordRetriever)
  ↓
T2.2 (createHybridRetriever — RRF combiner)
  ↓
T3.1 (export + tests + CHANGELOG)
```

## Phases

### Phase 1 — Schema

#### T1.1 — Migration: tsvector column + GIN index

##### Why this step
FTS requires a `tsvector` column indexed with GIN for efficient full-text queries.

##### Files to edit
- `packages/rag/src/vectorstore/migrations/0002_add_text_search.sql` (NEW)

##### TDD
```sql
-- Verify column exists after migration
SELECT column_name FROM information_schema.columns
WHERE table_name = 'chunks' AND column_name = 'text_search';
-- Verify GIN index exists
SELECT indexname FROM pg_indexes WHERE indexname = 'chunks_text_search_idx';
```

##### Acceptance criteria
- [ ] Migration runs on existing DB without data loss
- [ ] `text_search` column auto-populated from `text` on INSERT
- [ ] GIN index created

#### T1.2 — Schema definition update

##### Why this step
Drizzle schema must reflect the new column for type safety.

##### Files to edit
- `packages/rag/src/vectorstore/schema.ts` (modify)

##### TDD
```ts
// Verify schema type includes text_search
type _Assert = typeof chunks.$inferSelect extends { text_search: unknown } ? true : never;
```

##### Acceptance criteria
- [ ] `chunks` table has `text_search` column in Drizzle schema
- [ ] Typecheck clean

### Phase 2 — Retrievers

#### T2.1 — `createKeywordRetriever`

##### Why this step
FTS-only retrieval for cases where semantic similarity isn't needed.

##### Files to edit
- `packages/rag/src/retrievers/keyword-retriever.ts` (NEW)

##### TDD
```ts
// Returns chunks matching FTS query
const r = createKeywordRetriever({pool});
const results = await r.retrieve({query: 'postgres', top_k: 5, strategy: 'keyword', ...});
expect(results.length).toBeGreaterThan(0);
expect(results[0].score).toBeGreaterThan(0); // ts_rank score
```

##### Acceptance criteria
- [ ] `createKeywordRetriever({pool}): Retriever`
- [ ] Uses `to_tsquery('english', query)` for matching
- [ ] Uses `ts_rank(text_search, query)` for scoring
- [ ] Supports `filter` via existing `composeFilter`
- [ ] Supports `collection` filter
- [ ] Returns `ScoredChunk[]` sorted by ts_rank desc

#### T2.2 — `createHybridRetriever` (RRF)

##### Why this step
Combines vector + keyword results via Reciprocal Rank Fusion.

##### Files to edit
- `packages/rag/src/retrievers/hybrid-retriever.ts` (NEW)

##### TDD
```ts
const r = createHybridRetriever({pool, embedder});
const results = await r.retrieve({query: 'test', top_k: 5, strategy: 'hybrid', ...});
// Results should contain chunks from both vector and keyword, deduplicated
expect(results.length).toBeGreaterThan(0);
```

##### Acceptance criteria
- [ ] `createHybridRetriever({pool, embedder}): Retriever`
- [ ] Runs vector + keyword in parallel (`Promise.all`)
- [ ] Deduplicates by chunk ID
- [ ] RRF formula: `score = 1/(60 + rank_v) + 1/(60 + rank_k)`
- [ ] Chunks found by only one strategy get half-RRF: `1/(60 + rank)`
- [ ] Sorted by combined score desc, truncated to `top_k`

### Phase 3 — Exports + tests

#### T3.1 — Exports + tests + CHANGELOG

##### Why this step
Wire exports and validate.

##### Files to edit
- `packages/rag/src/retrievers/index.ts` (modify)
- `packages/rag/src/retrievers/__tests__/keyword-retriever.test.ts` (NEW)
- `packages/rag/src/retrievers/__tests__/hybrid-retriever.test.ts` (NEW)
- `CHANGELOG.md` (modify)

##### Acceptance criteria
- [ ] 10+ tests GREEN
- [ ] CHANGELOG entry
- [ ] All gates exit 0

## Coverage Matrix

| # | Requirement | Mapped to |
|---|---|---|
| 1 | tsvector column + GIN index | T1.1 |
| 2 | Drizzle schema updated | T1.2 |
| 3 | Keyword retriever (FTS) | T2.1 |
| 4 | Hybrid retriever (RRF) | T2.2 |
| 5 | Filter composition works with both | T2.1, T2.2 |
| 6 | Exports | T3.1 |
| 7 | Tests | T3.1 |
| 8 | CHANGELOG | T3.1 |
| 9 | Question #4 resolved | All |

**Coverage: 9/9 (100%).**

## Drawbacks & Risks

| # | Risk | Severity | Mitigation |
|---|---|---|---|
| 1 | `GENERATED ALWAYS AS` only supports `'english'` config — non-English text poorly tokenized | MEDIUM | Acceptable for v1; language-per-collection config is R3.x territory |
| 2 | RRF k=60 is a fixed constant — may not be optimal for all domains | LOW | k=60 is the standard; tuning deferred |
| 3 | Migration on large `chunks` table may be slow (generates tsvector for all rows) | MEDIUM | Acceptable for MVP scale; production migration strategy is ops concern |

## Unresolved Questions

(none — FTS nativo + RRF confirmed by user)

## Failure scenarios

| Scenario | Behavior |
|---|---|
| Query produces no FTS matches | Keyword retriever returns `[]`; hybrid falls back to vector-only results |
| `to_tsquery` fails on malformed query | Catch and fallback to `plainto_tsquery` (lenient parser) |
| tsvector column missing (pre-migration DB) | KeywordRetriever throws `RetrieverError` with clear message |
