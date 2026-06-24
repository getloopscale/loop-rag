# Discover Edge Case Review — cache-layer (M9)

Date: 2026-06-24
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/cache-layer-plan.md
Research questions analyzed: 9
Edge cases found: 5 (MUST FIX: 2, SHOULD TEST: 2, DOCUMENT: 1)

All cited reference paths verified to exist (llama-index base.py/cache.py/pipeline.py/kvstore/types.py; r2r prompts_handler.py `Cache[T]` at line 31 with ttl/invalidate/_evict_lru; anythingllm files/index.js UUID5 digest at line 175 + prisma `cache_data.belongsTo`/`expiresAt`; bullmq deduplication-options). Symbols confirmed present.

## MUST FIX

### EC-1: Q4 invalidation answer needs the exact in-repo mutation sites, which are not in scope
- **Affected question:** Q4 (invalidation) — also Q8 emit sites
- **Family:** Reference path / Scope
- **Scenario:** Q4 must propose WHERE the collection cache-epoch is bumped (every ingest/update/delete), but the plan's in-repo in-scope list names only the read-path integration points (`answer.ts`/`query.ts`/`embedders`/`retriever`/`analytics`/`eval`). The mutation handlers (`packages/api/src/server/handlers/documents.ts`, `.../handlers/collections.ts`, `packages/core/src/domain/pipeline/ingest.ts`) are not declared, so `/discover-execute` may answer "bump on mutation" without citing the concrete bump sites — leaving the #1-hazard mechanism under-specified.
- **Impact:** Blueprint's keystone (invalidation) lands vague → M9's `/to-plan` can't enumerate the bump call sites → stale-answer risk re-opens at implement time.
- **Suggested fix:** Add `packages/api/src/server/handlers/{documents,collections}.ts` + `packages/core/src/domain/pipeline/ingest.ts` to the in-repo in-scope row, and append to Q4's expected shape "…+ the exact mutation call sites that bump the epoch".

### EC-2: Q7 leans Redis-first, but theo-rag already ships Postgres (pg-boss) — a PG-backed shared cache is zero-new-dep
- **Affected question:** Q7 (dependencies)
- **Family:** Interpretation / Scope (Rule 9 / YAGNI)
- **Scenario:** Q7's Fase A is "`npm view` a Redis client", biasing the shared backend toward a NEW runtime dependency. But the repo already depends on Postgres (pg-boss worker + pgvector), so a Postgres-table-backed shared cache adds ZERO new deps and is per-tenant-keyable today. Investigating Redis first risks the blueprint recommending an avoidable dependency (M9 risk #4).
- **Impact:** Blueprint may default to Redis → `/deps-audit` surface + infra burden that the DoD explicitly wants to avoid for single-node deployments.
- **Suggested fix:** Reframe Q7 to evaluate a **Postgres-backed shared cache (reusing the existing `pg` dependency) as the PRIMARY shared backend, Redis as the documented alternative**, and confirm in-memory needs zero new deps.

## SHOULD TEST

### EC-3: Q5 must not misclassify retrieval similarity-threshold as a semantic CACHE
- **Affected question:** Q5 (semantic cache)
- **Suggested halt-loop checkpoint:** Before recording Q5, assert the answer explicitly distinguishes anythingllm's `similarityThreshold` (a *retrieval* filter) and llama-index `SimilarityMode` (an *embedding-comparison* enum) from a *query→answer cache* — and states "no peer ships a semantic answer-cache" as the honest negative finding (already half-covered by the Q5 checkpoint; make the retrieval-vs-cache distinction explicit so the negative finding isn't accidentally satisfied by a retrieval citation).

### EC-4: Q8 emit sites referenced inline but not in the scope table
- **Affected question:** Q8 (M5 observability)
- **Suggested halt-loop checkpoint:** Before recording Q8, verify `packages/api/src/server/handlers/answers.ts` and `.../handlers/retrievals.ts` (the `recordAnalyticsSafe` call sites) are read and cited — these are where `cache_hit`/`saved_latency_ms` must be emitted. Fold them into the in-repo in-scope row alongside EC-1's additions.

## DOCUMENT

### EC-5: Query-normalization rule for the exact answer-cache key is a design decision, not peer-discoverable
- **Accepted risk:** Q3 outputs a "normalization rule" for the query in the answer-cache key (lowercase/trim/unicode-fold?). Peers key on exact text or content-hash (no query normalization) — so this is NOT discoverable from references; it is a first-principles design choice the blueprint proposes and M9's `/to-plan` ratifies. Recording it as a deliberate decision (conservative default: trim + collapse internal whitespace only; NO lowercasing, to avoid acronym/case-sensitive corpora collisions) is acceptable; over-normalizing risks two different questions colliding on one cached answer (a correctness hazard sibling to the semantic-cache one).

## Summary

| Question | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|----------|-------------|----------|-------------|----------|
| Q1 | 0 | 0 | 0 | 0 |
| Q2 | 0 | 0 | 0 | 0 |
| Q3 | 1 | 0 | 0 | 1 |
| Q4 | 1 | 1 | 0 | 0 |
| Q5 | 1 | 0 | 1 | 0 |
| Q6 | 0 | 0 | 0 | 0 |
| Q7 | 1 | 1 | 0 | 0 |
| Q8 | 1 | 0 | 1 | 0 |
| Q9 | 0 | 0 | 0 | 0 |

**Verdict:** DISCOVERY PLAN NEEDS ADJUSTMENT — two MUST FIX (Q4 bump sites in scope; Q7 Postgres-first shared backend) absorb into v1.1 before `/discover-execute`. The plan is otherwise sound (4/4 corners, 9 ≤ 15 questions, all citations resolve, the invalidation keystone is correctly prioritized in D2).
