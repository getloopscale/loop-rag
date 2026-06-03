# Blueprint: R1.4 Vector retrieval (cosine via pgvector)

> **Version 1.0** — synthesizes how r2r (Python; primary) and supavec (TypeScript; secondary) implement vector retrieval over pgvector, plus Rule 9 evaluation of TS pgvector libraries. Decisions informed: (a) Retriever interface shape; (b) pre-filter vs post-filter combination; (c) distance metric API surface; (d) pgvector driver alignment with LoopScaleRag's `pg`; (e) Rule 9 verdict on TS pgvector helpers.

**Slug:** `r1-4-retrievers`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r1-4-retrievers-plan.md`
**Owner:** paulohenriquevn
**Generated:** 2026-06-03 via `/discover-execute`
**Confidence verdict:** TBD (updated by `/discover-confidence`)

## Context

R1.3 (Embedders) shipped 2026-06-03 (PR #3, tag `v0.0.0-rc.3`). R1.4 (Vector retrieval) is next per CLAUDE.md roadmap. R0.1 contract layer ships `RetrieveParamsSchema` (query, top_k, filter Mongo-style, strategy enum vector/keyword/hybrid) + `RetrievalResponseSchema` (trace_id + ScoredChunk[]); R0.2 schema ships `embeddings` table with HNSW cosine index on `vector(1536)`. Open questions on Retriever interface shape, pre/post-filter strategy, distance metric API, driver alignment, Rule 9 evaluation drive this discovery.

## Objective

Produce a blueprint that lets R1.4 to-plan lock decisions on (a) Retriever interface shape, (b) pre/post filter strategy, (c) distance metric API surface, (d) pgvector driver alignment with LoopScaleRag's `pg`, (e) Rule 9 verdict on TS pgvector helpers — each grounded in r2r + supavec evidence + at least one external snapshot.

---

## Coverage Corner 1 — Integration Tests

> One subsection per in-scope reference project. Populated by `/discover-execute` from Q1.

### r2r

<!-- TBD: Q1 — How does r2r test vector retrieval against a real Postgres in integration tests? -->

### supavec

<!-- DEFER-CORNER-SUB: supavec | Plan Q1 targets r2r only; supavec integration test pattern is observational not load-bearing for R1.4 decisions. -->

---

## Coverage Corner 2 — Dependencies

> Populated by Q2.

### r2r

<!-- TBD: Q2 — What pgvector client/driver + extension version does r2r pin? -->

### supavec

<!-- TBD partial from Q7 cross-reference — read packages/api/package.json langchain version pin -->

---

## Coverage Corner 3 — Tools

> Populated by Q3.

### r2r

<!-- TBD: Q3 — What docker-compose / dev setup does r2r use to bring up pgvector for tests? -->

### supavec

<!-- TBD partial from Q7 cross-reference — read LocalSetup.md -->

---

## Coverage Corner 4 — Techniques

> Populated by Q4, Q5, Q6.

### r2r — Pre-filter vs post-filter (Q4)

<!-- TBD: Q4 — How does r2r combine vector search with metadata filters? -->

### r2r — Distance metric default + API (Q5)

<!-- TBD: Q5 — What distance metric does r2r default to and how is it exposed in the API? -->

### r2r — Retriever interface boundary (Q6)

<!-- TBD: Q6 — What is r2r's Retriever interface boundary? -->

---

## Coverage Corner 5 — Prior Art

> Populated by Q7 (supavec TS pattern) + Q8 (Rule 9 web evaluation).

### supavec — TS retrieval pattern (Q7)

<!-- TBD: Q7 — How does supavec implement vector retrieval in TypeScript? -->

### Rule 9 — TS pgvector library evaluation (Q8)

<!-- TBD: Q8 — What mature TS libraries exist for pgvector retrieval? -->

#### BASELINE anchor (NOT a candidate; this is what LoopScaleRag already uses)

- `pg ^8.13.0` + custom SQL via `<=>` cosine operator — already shipped in R0.x; R1.4 wraps existing pattern into a `Retriever` interface.

#### Candidates evaluated

| Candidate | Verdict | Rationale | Snapshot |
|---|---|---|---|
| `@langchain/community/vectorstores/supabase` | TBD | TBD | TBD |
| `pgvector` npm package | TBD | TBD | TBD |
| `drizzle-orm` pgvector extension helpers | TBD | TBD | TBD |

---

## Cross-cutting Comparison

> Side-by-side table across r2r + supavec + pgvector-node BASELINE. Populated after all Qs answered.

| Dimension | r2r (Python) | supavec (TS+Supabase) | LoopScaleRag BASELINE (raw pg) |
|---|---|---|---|
| Vector driver | TBD | TBD | `pg ^8.13.0` |
| Distance metric default | TBD | TBD | cosine `<=>` (R0.2 HNSW vector_cosine_ops) |
| Filter strategy (pre/post) | TBD | TBD | TBD (this slice decides) |
| Retriever interface | TBD | TBD | TBD (R1.4 ships) |
| Integration test container | TBD | TBD | `ankane/pgvector:v0.5.1` |
| Extension init location | TBD | TBD | `npm run db:push` script |

---

## ADRs (synthesized from blueprint findings)

> Each ADR proposed here will feed R1.4 to-plan as a concrete decision candidate.

<!-- TBD: at least 5 ADRs drafted from findings (one per architectural decision A-E in Objective) -->

---

## Recommendations

> Drafted from synthesis. Each recommendation cites the question(s) that motivated it.

<!-- TBD: at least one recommendation per question -->

---

## Blocked questions (if any)

> Honest record of any question that could not be answered within the budget.

<!-- TBD: populated only if some Q ends with status `blocked` -->

---

## Compaction Boundary (OPTIONAL — only if context will be compacted before /to-plan)

> Per `discover-blueprint-golden-rule.md § Compaction Boundary — OPTIONAL`.

<!-- TBD: optional; declare only if compaction needed -->
