# Discovery Plan: Caching layer (embedding / answer / semantic) for RaaS — M9

> **Version 1.1** (2026-06-24 — absorbed `/discover-edge-cases`: EC-1 MUST FIX — added the in-repo mutation sites (`handlers/documents.ts`, `handlers/collections.ts`, `pipeline/ingest.ts`) to scope + Q4 now demands the exact epoch-bump call sites. EC-2 MUST FIX — Q7 reframed to evaluate a **Postgres-backed shared cache (reusing the existing `pg`/pg-boss dependency) as PRIMARY**, Redis as documented alternative, in-memory as zero-dep default. EC-4 — added the M5 emit sites (`handlers/answers.ts`, `handlers/retrievals.ts`) to scope. EC-3 reinforced as a Q5 checkpoint; EC-5 (query-normalization conservative default) recorded as a design note.)
>
> **Version 1.0** — Investigate how mature RAG/data peers implement a multi-layer cache (embedding cache, exact answer/retrieval cache, opt-in semantic cache) behind a pluggable port, and — critically — how they keep cached answers CORRECT when the corpus changes (invalidation) and isolated per tenant. Studies `llama-index` (BaseKVStore multi-backend + embedding cache + ingestion hash-cache at `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/cache.py`), `r2r` (generic `Cache[T]` with TTL+LRU at `.claude/knowledge-base/references/r2r/py/core/providers/database/prompts_handler.py`), and `anythingllm` (file-hash invalidation + per-workspace `cache_data` schema at `.claude/knowledge-base/references/anythingllm/server/prisma/schema.prisma`). Output blueprint enables M9's `/to-plan`.

**Slug:** `cache-layer`
**Owner:** paulohenriquevn
**Created:** 2026-06-24
**Time budget:** 3h (llama-index kvstore + embedding cache: 1.5h, r2r Cache[T] + anythingllm invalidation: 1h, deps/CVE: 0.5h)

## Context

ROADMAP.md § M9 promotes caching to a milestone for RaaS unit economics: the dominant per-`ask` cost is the LLM calls (generate at `packages/core/src/domain/pipeline/answer.ts:55` + the M0 grader at `answer.ts:69` + the M1 rewriter), and latency is seconds. A correctness-safe cache cuts both. The integration points already exist: the `Embedder` port (`packages/core/src/domain/embedders/types.ts:34`) is called at `packages/core/src/domain/retrievers/vector-retriever.ts:101` (query) and the ingest embed stage (document vectors); the composition root wires ports via selection helpers (`packages/api/src/server/providers/analytics-selection.ts:30` is the pattern to mirror); M5 analytics (`packages/api/src/server/store/analytics-sink.ts:15`) already carries `latency_ms` + tokens so the win is measurable; the M2 eval harness (`packages/core/src/domain/eval/evaluator.ts:80`) measures faithfulness so a semantic-cache regression gate has a home.

Three decisions make discovery worthwhile: (a) **port shape + backends** — what minimal `Cache` interface (get/set/delete + namespacing) supports both an in-memory impl and a shared (Redis/Postgres) impl, and how is fail-open expressed? (b) **invalidation** — the #1 hazard is a changed corpus serving a stale answer; do peers use TTL-only, file-hash deletion, or an epoch/version bump, and which is safe for an exact answer cache keyed on a collection? (c) **semantic cache correctness** — does any peer ship a similarity-threshold query cache, and if not, what is the safe design (off-by-default + threshold + M2 faithfulness gate)? Boundaries: `.claude/rules/architecture.md` (the cache port is domain; backend impls + selection are composition; fail-open keeps the request path resilient — `.claude/rules/architecture.md` DIP); `.claude/rules/testing.md` (a multi-tenant isolation test + an invalidation test are mandatory, not optional).

## Objective

Let M9's `/to-plan` decide, with citations: the `Cache` port surface + the in-memory/shared backend split + the selection-helper wiring; the embedding-cache key (content-hash) + TTL/size bound; the exact answer-cache key tuple + the invalidation mechanism (epoch bump on collection mutation); the opt-in semantic-cache design + its M2 faithfulness-regression gate; the per-tenant key-isolation scheme; and the M5 hit/miss + savings signals.

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison (epoch-bump vs TTL-only vs file-hash invalidation; in-memory vs Redis/Postgres backend; peers' absence of a semantic cache vs our gated design)
- [ ] ≥ 1 concrete decision proposal per question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/llama-index/` | `llama-index-core/llama_index/core/base/embeddings/base.py`, `.../core/ingestion/{cache,pipeline}.py`, `.../core/storage/kvstore/types.py` | Multi-backend KV abstraction + embedding cache + hash-keyed ingestion cache (richest port prior art) |
| `.claude/knowledge-base/references/r2r/` | `py/core/providers/database/prompts_handler.py` | Generic `Cache[T]` with TTL + LRU + `invalidate`/`clear` (eviction + invalidation prior art) |
| `.claude/knowledge-base/references/anythingllm/` | `server/utils/files/{index,purgeDocument}.js`, `server/prisma/schema.prisma` | File-hash cache invalidation on document delete + per-workspace `cache_data` schema (invalidation + multi-tenant prior art) |
| `.claude/knowledge-base/references/bullmq/` | `src/types/deduplication-options.ts` | TTL-bounded dedup key (TTL idiom in a Node/Redis context) |
| (in-repo) read-path integration points | `pipeline/answer.ts`, `pipeline/query.ts`, `embedders/types.ts`, `retrievers/vector-retriever.ts`, `store/analytics-sink.ts`, `providers/analytics-selection.ts`, `eval/evaluator.ts` | The contracts M9 wraps |
| (in-repo) mutation + emit sites (EC-1, EC-4) | `packages/api/src/server/handlers/documents.ts`, `packages/api/src/server/handlers/collections.ts`, `packages/core/src/domain/pipeline/ingest.ts` (epoch-bump sites); `packages/api/src/server/handlers/answers.ts`, `packages/api/src/server/handlers/retrievals.ts` (M5 emit sites) | Where invalidation bumps the epoch (Q2) + where cache hit/miss is recorded (Q5) |

### Out-of-Scope (explicit)

| Item | Why excluded |
|---|---|
| Distributed cache-coherence / invalidation broadcast across nodes | YAGNI for V1 — epoch bump in shared store (Redis/Postgres) is already coherent; multi-node pub/sub is a future item |
| Cache warming / preload strategies | Not in M9's DoD — reactive cache only |
| Value compression / sharding | Premature optimization (KISS) — JSON values + a size bound suffice for V1 |
| A standalone LRU npm dep | Rule 9 inverse — r2r shows LRU is ~10 lines in-memory; Redis backend delegates eviction to Redis `maxmemory` |
| Any project NOT cloned into `references/` | Cross-Project Rule |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** llama-index kvstore + embedding cache 1.5h; r2r `Cache[T]` + anythingllm invalidation 1h; deps/CVE 0.5h.

**Rationale:** llama-index is the richest port/backend prior art; r2r is the cleanest single-file TTL+LRU; anythingllm is the only peer with corpus-change invalidation + multi-tenant cache schema.

**Stop condition — per question:** Fase A empty after 3 retries → BLOCKED, continue. Never fabricate (Rule 3).

### D2 — Investigate invalidation as the keystone (not TTL convenience)

**Decision:** the answer-cache invalidation question (Q2) is the keystone — the blueprint must produce a mechanism that GUARANTEES a changed corpus never serves a stale answer, not merely a TTL that "probably" expires in time.

**Rationale:** M9's #1 documented risk is stale answers breaking the M0/M2 correctness thesis. TTL-only (the easy path some peers use) is insufficient for an exact answer cache; an epoch/version bump on mutation is the correctness-first design. Investigate whether peers do epoch-bump (expected: anythingllm does file-hash deletion, not epoch — so we likely design epoch from first principles + cite the gap honestly).

**Alternatives considered:** TTL-only (rejected — race window serves stale answers); full cache flush on any write (rejected — throws away cross-collection hits); per-collection epoch bump (favored — surgical + coherent in a shared store).

## Research Questions

> Corner assignment rationale: the **algorithmic techniques** are cache-keying, invalidation, and the semantic-cache correctness design (Q1–Q3). The **port surface + backend split + fail-open + selection-helper wiring** is structural/integration scaffolding → `tools` (Q4), alongside the M5 observability wiring (Q5). Multi-tenant isolation is folded into the port-namespacing technique (Q1) + the test plan (Q7), avoiding an artificial 7th question.

| # | Question | Corner | Reference project(s) | Fase A | Fase B | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How do peers **key cache entries** for (a) an embedding cache and (b) an exact answer/retrieval cache — content-hash vs raw text, what request fields enter the key, how normalized — AND how do they **scope keys per tenant** to prevent cross-workspace leakage? What are the safe looprag keys: `sha256(model+content)` for embeddings (wrapping `embedder.embed` at `packages/core/src/domain/retrievers/vector-retriever.ts:101` + the ingest embed stage) and `(workspace_id, collection_id, epoch, normalized query, strategy/top_k/filter/flags)` for answers? | techniques | `llama-index`, `r2r`, `anythingllm` | Read `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/base/embeddings/base.py` (query+batch embedding cache, hit/miss split) + `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/ingestion/pipeline.py` (sha256(content+config) hash) + `.claude/knowledge-base/references/r2r/py/core/providers/database/prompts_handler.py` (sorted-dict key) + `.claude/knowledge-base/references/anythingllm/server/prisma/schema.prisma` (`cache_data.belongsTo` tenant scoping) | Decide both key tuples + the conservative query-normalization rule (trim + collapse whitespace, NO lowercasing) + workspace-prefixed namespacing + the embedding wrap points | embedding + answer key-tuple proposal incl. tenant prefix + wrap points, with citations |
| Q2 | How do peers **invalidate** cached results when the corpus changes (TTL-only? file-hash delete? epoch/version bump?) — and which is safe for an exact answer cache keyed on a collection? Where exactly in looprag must the epoch be bumped? | techniques | `anythingllm`, `r2r`, in-repo | Read `.claude/knowledge-base/references/anythingllm/server/utils/files/index.js` + `.claude/knowledge-base/references/anythingllm/server/utils/files/purgeDocument.js` (UUID5(filename) cache delete on doc removal) + `.claude/knowledge-base/references/r2r/py/core/providers/database/prompts_handler.py` (`invalidate`/`clear`) + the in-repo mutation sites `packages/api/src/server/handlers/documents.ts`, `packages/api/src/server/handlers/collections.ts`, `packages/core/src/domain/pipeline/ingest.ts` | Compare TTL vs file-hash vs epoch-bump; propose a collection cache-epoch bumped on every ingest/update/delete AND enumerate the exact in-repo call sites that must bump it | invalidation mechanism proposal (epoch bump + the exact mutation call sites), with citations + an honest gap note that no peer does epoch (they file-hash-delete / TTL) |
| Q3 | Does any peer ship a **semantic cache** (similarity-threshold query reuse)? If not, what is the safe design (off-by-default + tunable threshold + an M2 faithfulness-regression gate) and how does it plug into `packages/core/src/domain/eval/evaluator.ts`? | techniques | `llama-index`, `anythingllm` | Grep peers for similarity-threshold caching; Read `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/base/embeddings/base.py` (`SimilarityMode`) + `.claude/knowledge-base/references/anythingllm/server/prisma/schema.prisma`/workspace `similarityThreshold` (retrieval, NOT cache) | Confirm absence in peers (distinguishing retrieval-similarity from cache-similarity); design off-by-default semantic cache + the M2 gate hookpoint in `evaluator.ts` | semantic-cache design + M2 gate proposal + explicit "no peer prior art" negative finding, with citations |
| Q4 | What minimal `Cache` **port surface + backend split** do peers use (in-memory vs shared), and how is **fail-open** expressed (a cache error falls through to the normal path)? How does it map to a looprag domain port mirroring `packages/core/src/domain/embedders/types.ts`, wired via a selection helper like `packages/api/src/server/providers/analytics-selection.ts`? | tools | `llama-index`, `r2r`, in-repo | Read `.claude/knowledge-base/references/llama-index/llama-index-core/llama_index/core/storage/kvstore/types.py` (BaseKVStore get/put/delete + collection namespacing) + `.claude/knowledge-base/references/r2r/py/core/providers/database/prompts_handler.py` (`Cache[T]` get/set/invalidate/clear + `_evict_lru`) + in-repo `packages/api/src/server/providers/analytics-selection.ts` (selection pattern to mirror) | Decide the get/set/delete surface + the in-memory + shared impl split + the fail-open contract + the `LOOPKNOWLEDGE_CACHE` selection helper | `Cache` port proposal (methods + namespacing + fail-open + selection wiring), with citations |
| Q5 | How is the cache **observed** — where do M5 hit/miss + saved-cost/saved-latency signals attach, mirroring the existing `QueryEvent`? | tools | (in-repo) | Read `packages/api/src/server/store/analytics-sink.ts` (`QueryEvent` fields) + the emit sites `packages/api/src/server/handlers/answers.ts` + `packages/api/src/server/handlers/retrievals.ts` | Decide the new `cache_hit`/`saved_latency_ms` fields + emit points | M5 extension proposal, with citations |
| Q6 | What shared backend minimizes new dependencies? looprag already ships Postgres (pg-boss/pgvector) — evaluate a **Postgres-table-backed shared cache (zero new dep) as PRIMARY**, Redis (client name+version, license, CVE) as the documented alternative; confirm the in-memory impl keeps single-node deployments dependency-free. | deps | (npm/osv), `bullmq`, in-repo | Check the in-repo `pg`/pg-boss usage (existing Postgres dep); inspect `.claude/knowledge-base/references/bullmq/src/types/deduplication-options.ts` (TTL idiom); `npm view` a Redis client + `osv-scanner` on an isolated install only as the alternative | Confirm a PG-backed shared cache adds zero new deps; Redis stays optional with permissive license + CVE count; in-memory needs zero new deps | deps-audit seed: PG-backed primary (no new dep) + Redis-optional caveat |
| Q7 | How are cache behaviors tested — fail-open, invalidation-on-mutation, **multi-tenant isolation** — following the repo's unit + integration (`packages/core/tests/integration/`) pattern? | tests | (in-repo) | Read an existing integration test under `packages/core/tests/integration/` + an embedder unit test under `packages/core/src/domain/embedders/` | Determine the deterministic test plan (in-memory backend; injected clock for TTL; epoch-bump assertion; cross-tenant miss assertion) | the cache test plan incl. the multi-tenant isolation test, with citations |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q7 | Covered |
| Dependencies | Q6 | Covered |
| Tools | Q4, Q5 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)** — techniques 3 (keying, invalidation, semantic), tools 2 (port+wiring, observability), deps 1, tests 1. Question count: 7 (≤ 15 budget; ≤ 3 per corner). Multi-tenant isolation is folded into Q1 (key namespacing) + Q7 (isolation test), not a standalone question.

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | declared reference path exists | Mark Qx BLOCKED "path not found", continue |
| Per-question Fase A | ≥ 1 hotspot OR 3 retries | Mark Qx BLOCKED "Fase A exhausted", continue |
| After answering Qx | section has ≥ 1 citation | Re-iterate Qx (1 retry max) |
| Q3 specifically (EC-3) | the answer DISTINGUISHES retrieval similarity-threshold (anythingllm `similarityThreshold`) + embedding `SimilarityMode` from a query→answer cache, and states "no peer ships a semantic answer-cache" as the honest negative finding (a retrieval citation must NOT satisfy the semantic-cache question) | Re-iterate Q3 to record the negative finding with the distinction |
| Before promising complete | all 4 corners populated + the invalidation mechanism (Q2) is concrete | Refuse promise, continue |

## Acceptance Criteria

- [ ] All 7 questions answered OR BLOCKED with reason
- [ ] Every citation resolves to a real path in `references/` or the in-repo tree
- [ ] Blueprint has: `Cache` port + backend split + fail-open; embedding-cache key + wrap point; answer-cache key tuple; invalidation mechanism (epoch bump + bump sites); off-by-default semantic cache + M2 gate; multi-tenant key isolation; M5 hit/miss + savings; test plan
- [ ] ≥ 1 ADR (expected: port shape; epoch-bump invalidation; semantic-cache-off-by-default + M2 gate; in-memory-default/Redis-optional)
- [ ] `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS

## Global Definition of Done

Per `.claude/rules/discover-blueprint-golden-rule.md`: 4 coverage corners populated, zero fabricated citations, ≥ 1 ADR.
