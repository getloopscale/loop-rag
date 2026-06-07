# Discovery Plan: r4-api-retrievals — REST retrieval API patterns

> **Version 1.1** — investigates how 3 production-grade RAG/vector projects (r2r, llama-index, anythingllm) expose vector retrieval over HTTP and against pgvector. Produces a blueprint informing the design of `POST /v1/retrievals` (`@usetheo/rag-api` R4.1.4 MVP — `strategy: 'vector'` only; `keyword`/`hybrid` return 501 until R2.1 ships). Out-of-scope: hybrid/keyword strategies (already deferred per ROADMAP), reranking (deferred to R2.2), agentic/RAG flows (those land in R4.1.5 answers slice).
>
> **v1.1 (2026-06-07)** — Absorbed 2 MUST FIX + 2 SHOULD TEST from `.claude/knowledge-base/reviews/r4-api-retrievals-edge-cases-2026-06-07.md`: **EC-1** (Q6 docker-compose path fabricated — verified non-existent; replaced with Dockerfile + README globs across r2r/ + r2r/py/ + r2r/services/); **EC-2** (Q1 Fase A extended to follow SearchSettings imports before Fase B Read); **EC-3** (Q2 halt-loop checkpoint added — top_k must be captured across BOTH router-layer + provider-layer); **EC-4** (Q5 halt-loop checkpoint added — comparison table requires explicit "recommendation for our TS Hono handler" 3rd column). EC-5 + EC-6 are blueprint-time annotations (deferred to blueprint ADRs D4 + D5 when `/discover-execute` produces it).

**Slug:** `r4-api-retrievals`
**Owner:** paulohenriquevn
**Created:** 2026-06-07
**Time budget:** 4h (per-project breakdown in ADR D1)

## Context

R4.1.4 Retrievals is the next slice after `r4-api-worker-pipeline-wiring` released as `v0.0.0-rc.12` on 2026-06-07. Per [`packages/api/ROADMAP.md` § R4.1.4](../../../../packages/api/ROADMAP.md):

- Endpoint: `POST /v1/retrievals` with `strategy: 'vector'` (MVP), `top_k`, `filter` (`MetadataFilter` JSONB), `collection_id`.
- Schema accepts `keyword`/`hybrid` but returns 501 while R2.1 hybrid is not shipped (CLAUDE.md open question #4).
- Gate: corpus 100 chunks ingested (now possible via real `pipeline.ingest`) + POST retrieval → `response.results[0].score > 0.7` + 5 items; latency p95 < 500ms.
- Blocker resolved by `r4-api-worker-pipeline-wiring` (READY_TO_MERGE → RELEASED rc.12 2026-06-07).

What we already know (no discovery needed):
- `@usetheo/rag/retrievers/createVectorRetriever` (R1.4 DONE) exposes `Retriever.retrieve(query, opts)` against pgvector with HNSW cosine. Confirmed at `packages/rag/src/retrievers/vector-retriever.ts`.
- `Retriever` interface + `composeFilter(filter, builder)` API + `ensureHnswIndex(pool)` helper are stable (R1.4 hardening rc.4 → rc.7).
- `pipeline.query(question, opts)` is the orchestrator wrapping the retriever (R1.5 DONE).
- `createApp({pool, embedder})` DIP slot pattern is established (R4.1.2 collections-pg precedent + R4.1.3 documents-pg).
- Hono + `@hono/zod-openapi` toolkit is locked.

What we DON'T know (this discovery exists to close):
- How do other production-grade RAG REST APIs shape the `POST /retrievals` request/response semantics (q1)?
- How do they bound the `top_k` ceiling + offset/limit pagination? (q2)
- How does the score combiner / threshold map to filter semantics in their query DSL? (q3)
- What integration test patterns prove `score > 0.7` against a deterministic gold corpus? (q4)
- What deps does r2r use specifically for vector ranking? Already in our deps tree or new? (q5)
- What's the local-dev story (docker-compose, seed fixtures) that the test gate consumes? (q6)

## Objective

The blueprint should enable us to lock the R4.1.4 plan with:

- [ ] A concrete request schema (Zod) for `POST /v1/retrievals` matching at least 2 production-grade prior arts (r2r + llama-index)
- [ ] A response schema (results[] + scores + chunk references) consistent with prior art
- [ ] A pagination + top_k ceiling policy backed by at least 2 references
- [ ] An integration test fixture pattern proving the score-threshold gate against a real corpus
- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for r2r + llama-index + anythingllm
- [ ] Recommendations section provides at least one concrete decision proposal per in-scope research question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/r2r/` | `py/core/main/api/v3/retrieval_router.py`, `py/shared/api/models/retrieval/`, `py/tests/unit/retrieval/`, `py/tests/integration/`, `docs/documentation/retrieval/` | r2r ships a REST-first retrieval API — closest analog to what we're building. Python FastAPI router shape informs our Hono/Zod schema. |
| `.claude/knowledge-base/references/llama-index/` | `llama-index-integrations/retrievers/` (just inventory which retrievers exist + signatures), `llama-index-integrations/vector_stores/llama-index-vector-stores-postgres/` | llama-index defines the canonical `BaseRetriever` interface + `VectorStoreIndex.as_retriever()` semantics. Borrowed terminology (top_k, alpha, mode). |
| `.claude/knowledge-base/references/anythingllm/` | `server/utils/vectorDbProviders/pgvector/`, `server/__tests__/utils/vectorDbProviders/pgvector/`, `server/endpoints/document.js` | anythingllm is JS (closest to our TS stack) + uses pgvector. How they shape their REST handler + pgvector queries + tests. |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/r2r/docs/documentation/retrieval/agentic-rag.md` | Agentic RAG belongs to R4.1.5 answers, not R4.1.4 retrievals |
| `.claude/knowledge-base/references/r2r/docs/documentation/retrieval/advanced-rag.md` | Same — RAG flows beyond simple vector retrieval are R4.1.5 |
| `.claude/knowledge-base/references/r2r/docs/documentation/retrieval/hybrid-search.md` | Hybrid is deferred to R2.1 (CLAUDE.md #4) — schema accepts but handler returns 501 in R4.1.4 |
| `.claude/knowledge-base/references/llama-index/llama-index-integrations/retrievers/llama-index-retrievers-bm25` | BM25 is keyword search — deferred to R2.1 |
| `.claude/knowledge-base/references/llama-index/llama-index-integrations/postprocessor/` | Reranking is R2.2 — out-of-scope |
| `.claude/knowledge-base/references/anythingllm/server/utils/vectorDbProviders/chromacloud/`, `zilliz/`, etc. | Only pgvector matters for our stack |
| `.claude/knowledge-base/references/bullmq/`, `pg-boss/`, `inngest-js/` | Queue libraries — already used (pg-boss) or out-of-scope; not retrieval-related |
| Any project NOT cloned into `.claude/knowledge-base/references/` | Cross-Project Rule: never claim a project feature without reading its source |
| Build artifacts: `.venv/`, `node_modules/`, `__pycache__/`, `dist/` in any project | Standard exclusion |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** r2r: 2h (deepest dive — REST router is direct analog); llama-index: 1h (signature + terminology reference only); anythingllm: 1h (JS pgvector handler pattern). Total: 4h.

**Rationale:** r2r is the closest production-grade analog to what we're building (REST API + Python is bridgeable to Hono + TS; we're not copying impl, we're borrowing shape). llama-index gives us canonical terminology. anythingllm shows the closest tech-stack analog (JS + pgvector). Heavy r2r weight reflects "blueprint depth ∝ analog closeness".

**Alternatives considered:** (a) equal split across 3 (rejected — over-weights llama-index where we only need terminology); (b) r2r-only deep dive (rejected — misses TS/JS pattern from anythingllm); (c) 6h total (rejected — over-budget for a slice that already has high pre-discovery confidence per the precedent of R4.1.3 documents).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 consecutive retries with different query variants (e.g., pattern → kind-based → alternate path → broader scope), mark the question BLOCKED with reason "Fase A exhausted — no hotspots found" and continue to the next.

**Stop condition — per project (mandatory):** When a project's time budget is exhausted with N questions still pending, mark all remaining questions for that project as BLOCKED with reason "budget exhausted" and continue with the next project.

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted. Honest BLOCKED with reason is required (Unbreakable Rule 3).

**Consequences:** the halt-loop will stop iterating on a project when its budget is exhausted, even if some questions remain blocked. The blueprint will surface blocked questions explicitly in the `## Blocked questions (if any)` section.

### D2 — Investigation depth (Fase A → Fase B)

**Decision:** All code-shape questions use Fase A (ast-grep / Glob) → Fase B (Read at hotspot). Text-shape questions (READMEs, docs files) skip Fase A and go directly to Read.

**Rationale:** Fase A produces a hotspot map cheaply; Fase B captures intent + comments. Two-phase prevents both over-reading (Fase A bounds the surface) and shallow citations (Fase B captures line-exact citations the blueprint needs).

**Consequences:** plan calls out which questions are code-shape vs text-shape explicitly per row.

### D3 — Citation depth target

**Decision:** Each Fase B Read produces line-exact citations of the form `references/{project}/{path}:line` for every claim in the blueprint. Blueprint paragraphs without a line-exact citation are blocked from `discover-confidence` SHIPPABLE.

**Rationale:** the `discover-blueprint-golden-rule.md § Fabricated citation hard cap` requires `Path.exists()` resolution. Line-exact citations make false-positives nearly impossible.

**Consequences:** blueprint prose is denser with citations than typical docs — that's the point.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — ast-grep/Glob map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | What HTTP shape does r2r's `POST /v3/retrieval/search` endpoint expose (request schema + response shape + status codes)? | techniques | `.claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py` + `references/r2r/py/shared/api/models/retrieval/responses.py` + transitive imports | Glob the 2 files; Grep for `@router.post`/`async def search`/`SearchResponse`/`SearchSettings` to locate the route handler + request/response models. **EC-2 absorbed:** then Grep `from .* import .*Search.*` in retrieval_router.py to follow request-model imports BEFORE Fase B (typically `core/base/abstractions/` or `core/main/abstractions/`) | Read the handler AND every module from which Search-related symbols are imported (self-contained method) | Table: request_field → type → default → constraint, response_field → type → meaning, status_codes → meaning, with `references/.../path:line` per row |
| Q2 | How does r2r bound `top_k` / `limit` / pagination on retrieval? Hard cap? Defaults? | techniques | `.claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py` + `references/r2r/py/shared/api/models/retrieval/` | `ast-grep run -p 'limit: int = $$$' --lang python references/r2r/` AND `ast-grep run -p 'top_k: int = $$$' --lang python references/r2r/` to find ceiling declarations | Read each match in context (the declaring class + JSDoc) | Numeric defaults + ceilings + rationale + citations |
| Q3 | What's r2r's vector-search filter DSL shape? (metadata filter syntax, allowed operators) | techniques | `.claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py` + `references/r2r/py/shared/` | Grep for `filter` / `metadata_filter` / `FilterCondition` in the retrieval_router and its imports | Read each filter type/class definition + its operator set | Filter type signature + operator list ($eq, $gt, $in, $contains, …) + nesting rules + citations |
| Q4 | How does r2r integration-test vector retrieval against a real corpus? What's the score-threshold gate pattern? | tests | `.claude/knowledge-base/references/r2r/py/tests/unit/retrieval/` + `references/r2r/py/tests/integration/` | Glob for `test_*.py` files in both dirs; Grep for `score > ` / `recall_at_k` / `assert` related to score thresholds | Read each test fixture + assertion; capture which embedder + seed corpus + threshold | Table: test_name → embedder used → corpus shape → assertion type → threshold value, with citations |
| Q5 | Compare how r2r (Python) and anythingllm (JS) shape their pgvector retrieval handler — query SQL? top_k? metadata filter? | techniques | `.claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py` (Python) + `references/anythingllm/server/utils/vectorDbProviders/pgvector/index.js` (JS) | Glob both files; `ast-grep run -p 'async function $$$' --lang js references/anythingllm/server/utils/vectorDbProviders/pgvector/` AND `ast-grep run -p 'async def $$$' --lang python references/r2r/` for handler functions | Read both handler functions side-by-side comparing SQL builder, params, filter handling | Side-by-side table: aspect (SQL builder, params binding, filter encoding) → r2r approach → anythingllm approach → recommendation for our TS Hono handler |
| Q6 | What deps does r2r pull in for vector retrieval (embedder + pgvector + ranking)? Container build + run story (Dockerfile + READMEs)? | deps + tools | `.claude/knowledge-base/references/r2r/py/pyproject.toml` (deps — text-shape) + `references/r2r/py/Dockerfile` + `references/r2r/README.md` + `references/r2r/py/README.md` (tools — text-shape) **(EC-1 absorbed: original `docker-compose*.yml`/`Makefile` paths were fabricated — verified non-existent. r2r has no docker-compose at any path; Dockerfile + READMEs are the actual local-dev sources.)** | SKIP Fase A for both (text-shape). Glob for `pyproject.toml`, `Dockerfile`, `README*.md` across `r2r/`, `r2r/py/`, `r2r/services/` | Read each file fully; identify ranking libs (e.g., rrf, rank-bm25, voyage) + Postgres setup story | Two-section answer: (a) deps list + version ranges + role (per-dep classification borrow/ignore/already-have per Rule 9 — see EC-6 deferred to blueprint ADR D5); (b) container build + run runbook (Dockerfile stages, README run cmd) |

## Coverage Matrix

Every Coverage Corner MUST have at least one Research Question mapped to it. If a corner is empty, an ADR MUST justify deferral.

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q4 | Covered |
| Dependencies | Q6 (deps half) | Covered |
| Tools | Q6 (tools half) | Covered |
| Techniques | Q1, Q2, Q3, Q5 | Covered |

**Coverage: 4/4 corners covered (100%)**

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | All `references/{project}/{path}` declared in Qx Fase A row exist (use `test -f` or `test -d`) | Mark Qx BLOCKED with reason "path not found", continue to next |
| Per-question Fase A budget | Fase A returned at least one hotspot OR 3 query-variant retries attempted | After 3 retries with empty results, mark Qx BLOCKED with reason "Fase A exhausted"; continue |
| After answering Qx | Blueprint section under Qx has at least one line-exact citation (`{project}/{path}:line`) | Re-iterate Qx (1 retry max) |
| Mid-loop sanity | Total citations to `references/` ≥ 1 / 200 words of blueprint prose | Add citations to under-cited paragraphs (1 retry max) |
| Per-project time budget | r2r ≤ 2h, llama-index ≤ 1h, anythingllm ≤ 1h | When exhausted, mark remaining Qx for that project BLOCKED reason "budget exhausted" |
| Before promising complete | All 4 coverage corners have populated sections; at least one cross-cutting comparison table populated | Refuse promise, continue iterating |
| **EC-3 absorbed — Q2 multi-layer top_k** | Q2 answer captures top_k ceiling at BOTH router-layer (`retrieval_router.py`) AND provider-layer (Grep `top_k` across full `r2r/py/core/` subtree, not just the router). If only one layer captured, mark Q2 PARTIAL and re-iterate with broader scope. | Mark Q2 PARTIAL; re-iterate with broader `--lang python references/r2r/py/core/` Grep pattern; max 1 retry |
| **EC-4 absorbed — Q5 recommendation column** | Q5 comparison table MUST have 3 columns: (a) r2r approach; (b) anythingllm approach; (c) **explicit "recommendation for our TS Hono handler"** (synthesis). Without (c), the blueprint provides observation but not synthesis → fails Acceptance Criterion "Recommendations section provides at least one concrete decision proposal per in-scope research question". | If column (c) missing after Fase B, re-iterate Q5 with prompt focused on synthesis; max 1 retry |

## Acceptance Criteria

Observable conditions for "this discovery is done":

- [ ] All 6 research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path (`Path.exists()` resolves)
- [ ] At least one ADR section in the blueprint synthesizes decisions taken (terminology to borrow, top_k ceiling, filter DSL shape, integration test pattern)
- [ ] Cross-cutting comparison table populated comparing r2r ⇄ anythingllm on the pgvector retrieval handler dimension
- [ ] Time budget respected per project (2h / 1h / 1h)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/r4-api-retrievals-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations (all `Path.exists()` resolve; line-exact preferred)
- [ ] Coverage Matrix 100% covered (no ADR-deferred corners)
- [ ] ADRs reference at least one principle from project rules: SOLID (Q5 comparison surfaces SRP for our handler); DRY (Q1 informs reusing R1.4 retriever + R1.5 pipeline.query); KISS (top_k bounding per Q2 keeps API simple); YAGNI (out-of-scope explicit on hybrid/keyword/rerank); Rule 9 / `architecture.md` § DIP (our handler depends on `Retriever` interface, not pgvector concrete).

## Cross-references

- Parent ROADMAP: [`packages/api/ROADMAP.md § R4.1.4`](../../../../packages/api/ROADMAP.md)
- Precedent slice (DONE, similar shape): [`r4-api-documents-plan.md`](../plans/r4-api-documents-plan.md) — R4.1.3 documents async
- Library retriever (READY consumer): `packages/rag/src/retrievers/vector-retriever.ts` (R1.4 DONE)
- Project rule on retrieval boundaries: `.claude/rules/architecture.md § 2 DIP`
- Cycle SoT: `.claude/rules/cycle-discover.md`
- Golden rule: `.claude/rules/discover-plan-golden-rule.md` (this plan must comply: 6 questions ≤ 15, all 4 corners populated, no fabricated citations)
