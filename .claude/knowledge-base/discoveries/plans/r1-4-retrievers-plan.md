# Discovery Plan: R1.4 Vector retrieval (cosine via pgvector)

> **Version 1.0** — Investigate how `r2r` (Python; primary) and `supavec` (TypeScript; secondary) implement vector retrieval over pgvector to inform R1.4 LoopScaleRag implementation. R0.1 contract layer already defines `RetrieveParamsSchema` (query, top_k, filter, strategy: vector|keyword|hybrid) + `RetrievalResponseSchema` (trace_id, results: ScoredChunk[]); R0.2 ships HNSW cosine index on `embeddings.vector(1536)`; R1.3 just delivered `Embedder` interface. Open questions: pre-filter vs post-filter combination with HNSW + WHERE; distance metric choice surfaced in API; Retriever interface boundary (DIP); pgvector client/driver choice; TS pgvector library Rule 9 evaluation. Blueprint will recommend ADRs for R1.4 to-plan.

**Slug:** `r1-4-retrievers`
**Owner:** paulohenriquevn
**Created:** 2026-06-03
**Time budget:** ~4h (r2r: 2h, supavec: 1h, prior_art web: 1h)

## Context

R1.3 (Embedders) shipped 2026-06-03 (PR #3 merged, tag `v0.0.0-rc.3`). Per CLAUDE.md (commit `05c51c1`) the next roadmap item is **R1.4 Vector retrieval**, currently marked "Partial (raw SQL nos testes)":

- `tests/integration/retrieval/retrieval.test.ts` already exercises pgvector via raw SQL (`<=>` cosine operator) with `stubEmbed` from R0.3 — proves the schema works, but there is no `Retriever` interface yet.
- R0.1 contract layer (`src/core/retrieval/`) declares `RetrieveParamsSchema` (query, top_k 0-100 default 8, filter MetadataFilter Mongo-style, rerank boolean, max_chunks_per_document, recency_bias, collection, strategy enum `vector|keyword|hybrid`) + `RetrievalResponseSchema` (trace_id + ScoredChunk[]).
- R0.2 schema (`src/vectorstore/schema.ts`) ships `embeddings` table with `vector('vector')` notNull + HNSW cosine index + unique `(chunk_id, provider, model)` index.
- R1.3 just shipped `Embedder` interface (`looprag/embedders`) — query embedding is a solved upstream concern; R1.4 consumes it.
- CLAUDE.md gate for R1.4: dado um fact conhecido em chunk X, `retrieve(query)` retorna X no top-1 com `score >= 0.7`.

Open architectural questions BEFORE R1.4 to-plan can lock decisions:

1. **Retriever interface shape** — mirror `Loader<TIn>` (R1.1) + `Chunker<TIn>` (R1.2) + `Embedder` (R1.3) factory-function pattern? Or class-based per upstream conventions? Need to see how r2r structures its retrieval boundary (DIP).
2. **Pre-filter vs post-filter** — WHERE clauses + HNSW index interact non-trivially (HNSW returns approximate top-k; filtering AFTER drops valid neighbours; filtering BEFORE bypasses HNSW for low-selectivity filters). r2r `database/chunks.py` + `database/filters.py` should reveal the chosen path.
3. **Distance metric default** — pgvector exposes cosine `<=>`, L2 `<->`, inner product `<#>`. R0.2 schema defaults HNSW to `vector_cosine_ops` (cosine). Confirm r2r's default + how it's exposed to the API.
4. **pgvector client/driver** — LoopScaleRag uses `pg ^8.13.0` (R0.x). r2r is async-Python; what driver (`asyncpg`? `psycopg`?) and what extension version is pinned? Maps to LoopScaleRag `pg` choice or surfaces driver-specific quirks.
5. **TS pgvector library landscape** — Inquebrável Rule 9 ("Não Reinvente a Roda"). Is there a mature TS pgvector helper? `@langchain/community/vectorstores/supabase`? `drizzle-orm` pgvector helpers? Native `pg` is the baseline; we evaluate alternatives via prior_art corner.

Project rules cited:
- `.claude/rules/architecture.md` § DIP layers (pending TODO placeholders — this discovery surfaces the Retriever boundary that any project-level architecture rule must respect)
- `.claude/rules/contracts-and-integration-tests-golden-rule.md` — Q1 will inform R1.4 plan's `## Integration Tests` section
- Inquebrável Rule 9 (Não Reinvente) — drives prior_art Q8 evaluation
- Inquebrável Rule 13.5 (DIP) — drives Q6 Retriever interface boundary investigation

## Objective

Produce a blueprint that lets R1.4 to-plan lock decisions on (a) Retriever interface shape, (b) pre/post filter strategy, (c) distance metric API surface, (d) pgvector driver alignment with LoopScaleRag's `pg`, (e) Rule 9 verdict on TS pgvector helpers — each grounded in r2r + supavec evidence + at least one prior_art external source.

Success criteria:

- [ ] All 8 research questions answered with citations to `.claude/knowledge-base/references/` OR external snapshots in `discoveries/snapshots/r1-4-retrievers/`
- [ ] Cross-cutting comparison table populated for r2r + supavec (and pgvector-node baseline)
- [ ] Recommendations section provides at least one concrete decision proposal per question
- [ ] At least one ADR per architectural decision listed above (a-e) draftable from blueprint
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/r2r/` | `py/core/providers/database/{chunks,filters,postgres,base}.py`, `py/core/main/services/retrieval_service.py`, `py/shared/api/models/retrieval/`, `py/tests/integration/test_retrieval.py`, `py/pyproject.toml`, `docker/compose.yaml`, `docs/documentation/retrieval/{search-and-rag,hybrid-search}.md`, `docs/cookbooks/local.md` | Primary reference — production-grade pgvector retrieval impl with proven HNSW + metadata-filter combination |
| `.claude/knowledge-base/references/supavec/` | `packages/api/src/controllers/search.ts`, `packages/api/package.json`, `package.json`, `supabase/`, `LocalSetup.md` | Secondary — TS+Supabase RAG stack; closest analog to LoopScaleRag stack; shows langchain wrapper trade-off |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/r2r/py/core/agent/` | Agentic retrieval (R3.1+); out of R1.4 scope |
| `.claude/knowledge-base/references/r2r/py/core/providers/{llm,embeddings,auth,crypto,email,file,ocr,orchestration,scheduler,ingestion}/` | Not retrieval; R1.3 already covered embeddings; rest unrelated |
| `.claude/knowledge-base/references/r2r/py/sdk/` + `r2r/js/` SDK clients | SDK shape is R4.2/R4.3 concern (other repos) |
| `.claude/knowledge-base/references/supavec/apps/` (next.js dashboard) | Dashboard is R4.4 concern (other repo); not retrieval |
| `.claude/knowledge-base/references/supavec/eval/` | Evaluation harness is R2.3 concern |
| `.claude/knowledge-base/references/*/build/`, `dist/`, `node_modules/`, `.venv/` | Build artifacts |
| Reranking-specific code paths (Cohere/Voyage/cross-encoder) | R2.2 concern; blocked by open question #5; outside R1.4 |
| Hybrid keyword+vector RRF combination depth | R2.1 concern; blocked by open question #4; we read r2r `hybrid-search.md` only for context, not impl details |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** r2r 2h (4 questions); supavec 1h (2 questions); prior_art web 1h (2 questions). Total ~4h.

**Rationale:** r2r is the deepest pgvector retrieval reference in our `references/` tree (used in R1.3 for embeddings provider patterns); 2h allows reading filters.py + chunks.py + base.py + integration tests with comments. supavec is text-shape lighter — its controllers/search.ts is ~150 LoC; 1h covers it + LocalSetup.md + package.json. prior_art needs WebSearch + WebFetch for 2 candidate library snapshots which the engine caps at ~30min per fetch.

**Alternatives considered:** equal split (r2r 1.3h, supavec 1.3h, prior_art 1.3h — rejected: r2r owns 4 questions and needs deeper Read), r2r-only (rejected: supavec is the TS analog and prior_art Rule 9 is mandatory), no budget (rejected: explicit budget keeps halt-loop honest).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 consecutive retries with different query variants (e.g., pattern → kind-based → alternate path → broader scope), mark the question BLOCKED with reason "Fase A exhausted — no hotspots found" and continue to the next.

**Stop condition — per project (mandatory):** When a project's time budget is exhausted with N questions still pending, mark all remaining questions for that project as BLOCKED with reason "budget exhausted" and continue with the next project.

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted. Honest BLOCKED with reason is required (Inquebrável Rule 3).

**Consequences:** halt-loop stops iterating on a project when its budget is exhausted, even if some questions remain blocked. Blueprint will surface blocked questions explicitly.

### D2 — Investigation depth

**Decision:** **Selective deep Read** — for r2r retrieval-service + filters + chunks + base, read end-to-end (these are the load-bearing files for our R1.4 design decisions). For supavec search.ts, read end-to-end (it is small). For r2r tests + docs + pyproject.toml + docker-compose, Grep-then-Read targeted hotspots only.

**Rationale:** Files driving architectural decisions (interface shape, filter strategy, distance metric API) deserve full Read so context isn't lost. Configuration + test scaffolding is text-shape and full Read would waste budget. Alternatives: full Read everything (rejected — token budget), Grep-only (rejected — loses prose context required for ADR Rationale).

**Consequences:** the deep-Read set has size budget; if any single file exceeds ~600 LoC, switch to Grep + targeted-range Read and surface the limitation in the blueprint Honesty footnote.

### D3 — DEFER hybrid + reranking specifics

**Decision:** Read r2r `docs/documentation/retrieval/hybrid-search.md` for CONTEXT only (1 question Q5 touches it indirectly via "hybrid keyword+vector default"). Do NOT investigate r2r's RRF combine code or Cohere/Voyage rerank impl.

**Rationale:** R2.1 (hybrid) is blocked by open question #4 in CLAUDE.md; R2.2 (reranking) by #5. Investigating them now wastes budget on decisions we can't lock yet. R1.4 ships `vector` strategy only; `keyword` + `hybrid` are R2.1's domain.

**Consequences:** blueprint will explicitly mark hybrid/rerank as DEFER + reference this ADR; downstream R2.x discovery will revisit.

### D4 — DEFER local-only dev environment specifics

**Decision:** Read r2r `docker/compose.yaml` for Postgres + pgvector image choice + ports + extension setup; DO NOT investigate r2r's full stack composition (Hatchet workflow engine, Unstructured ingestion, etc.).

**Rationale:** R1.4 needs to know which pgvector image r2r tests against (for parity validation against LoopScaleRag's `ankane/pgvector:v0.5.1`) but NOT how r2r boots its full RAG stack. KISS + YAGNI.

**Consequences:** Q3 answer focuses on the pgvector container row + extension creation SQL only.

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad — ast-grep / Grep map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does r2r test vector retrieval against a real Postgres in integration tests? Container setup, test isolation, assertion patterns. | tests | `.claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py` | `ast-grep run -p 'async def test_$NAME($$$): $$$' --lang python .claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py` to enumerate test cases; cross-check with `Grep -rn "pytest.fixture" .claude/knowledge-base/references/r2r/py/tests/` for shared fixtures | Read each test function body + the fixture setup; capture pgvector container choice, isolation strategy (truncate vs separate schema), and ScoredChunk-equivalent assertion shape | Table: test name → container/fixture → isolation strategy → assertion type, plus inline citation `references/r2r/.../path:line` per row |
| Q2 | What pgvector client/driver + extension version does r2r pin? Is it `asyncpg`, `psycopg`, or `pgvector-python`? | deps | `.claude/knowledge-base/references/r2r/py/pyproject.toml` | SKIP Fase A — text-shape. `Grep -n "asyncpg\|psycopg\|pgvector" .claude/knowledge-base/references/r2r/py/pyproject.toml` | Read each match in context; cross-check with r2r `database/postgres.py` initialization to confirm runtime driver | Driver name + version + extension version + citations |
| Q3 | What docker-compose / dev setup does r2r use to bring up pgvector for tests? Which image + how is the extension created? | tools | `.claude/knowledge-base/references/r2r/docker/compose.yaml`, `.claude/knowledge-base/references/r2r/docs/cookbooks/local.md` | SKIP Fase A — text-shape. Direct Read of compose.yaml + local.md | Read both files; capture pgvector image tag + `CREATE EXTENSION vector` location + port mapping + any init scripts | Image tag + extension-init mechanism + step-by-step local setup, with citations |
| Q4 | How does r2r combine vector search with metadata filters? Pre-filter (WHERE before HNSW) or post-filter (top-k then filter)? How is filter SQL generated? | techniques | `.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py`, `.claude/knowledge-base/references/r2r/py/core/providers/database/filters.py` | `ast-grep run -p 'def $NAME($$$): $$$' --lang python .claude/knowledge-base/references/r2r/py/core/providers/database/filters.py` to enumerate filter-builder functions; `Grep -n "WHERE\|<=>\|<->\|<#>" .claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py` for SQL composition sites | Read each filter-builder + each vector-query function; capture WHERE composition with HNSW; check if HNSW + filter combined in single SELECT or two-phase | Strategy name (pre/post/hybrid) + SQL fragment evidence + edge cases (e.g., empty filter, contradictory filter) + citations |
| Q5 | What distance metric does r2r default to and how is it exposed in the API? Cosine `<=>`, L2 `<->`, or inner product `<#>`? Is the choice configurable per query OR fixed at index creation? | techniques | `.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py`, `.claude/knowledge-base/references/r2r/py/shared/api/models/retrieval`, `.claude/knowledge-base/references/r2r/docs/documentation/retrieval/search-and-rag.md` | `Grep -n "<=>\|<->\|<#>\|cosine\|l2\|inner_product\|distance_metric" .claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py` + Grep across `shared/api/models/retrieval/` | Read each SQL composition; check API model defaults; read docs for user-facing language | Default metric + override mechanism (request param vs index-time) + index-ops choice (vector_cosine_ops etc.) + citations |
| Q6 | What is r2r's Retriever interface boundary? Abstract base class, protocol, or duck-typed? Where is DIP enforced? | techniques | `.claude/knowledge-base/references/r2r/py/core/providers/database/base.py`, `.claude/knowledge-base/references/r2r/py/core/main/services/retrieval_service.py` | `ast-grep run -p 'class $NAME($$$): $$$' --lang python .claude/knowledge-base/references/r2r/py/core/providers/database/base.py` to enumerate base classes; `Grep -n "ABC\|abstractmethod\|Protocol" .claude/knowledge-base/references/r2r/py/core/providers/database/base.py` | Read base class declarations + key abstract methods; cross-check with retrieval_service.py to see how the boundary is consumed | Interface shape (ABC vs Protocol vs duck), method names, evidence of DIP, plus structural comparison with LoopScaleRag's Loader<TIn>/Chunker<TIn>/Embedder pattern, citations |
| Q7 | How does supavec implement vector retrieval in TypeScript? Does it use `@langchain/community/vectorstores/supabase` as the abstraction OR raw Supabase RPC + pgvector? How are filters and top-k handled? | prior_art | `.claude/knowledge-base/references/supavec/packages/api/src/controllers/search.ts`, `.claude/knowledge-base/references/supavec/packages/api/package.json`, `.claude/knowledge-base/references/supavec/supabase/` | `Grep -rn "SupabaseVectorStore\|match_documents\|similaritySearch\|<=>" .claude/knowledge-base/references/supavec/packages/api/src/` for retrieval surface; List `.claude/knowledge-base/references/supavec/supabase/` for migrations/functions revealing pgvector schema | Read search.ts end-to-end; read package.json deps for langchain version pin; read supabase migrations to see if pgvector match_documents RPC is custom or library-provided | Pattern name (wrapper vs raw) + deps used + filter mechanism + top-k limit + score threshold logic, with citations |
| Q8 | Rule 9 evaluation — What mature TS libraries exist for pgvector retrieval that LoopScaleRag could adopt instead of writing raw SQL? Evaluate at least 3 candidates (e.g., `@langchain/community/vectorstores/supabase`, `pgvector` npm package, drizzle-orm pgvector helpers). Recommend ADOPT/REJECT per candidate with rationale. | prior_art | (web) | WebSearch + WebFetch (allowlisted domains: npmjs.com, github.com) — snapshots saved to `discoveries/snapshots/r1-4-retrievers/{sha256}.md` per cited URL. Min 3 candidate libs; for each: registry page snapshot + README snapshot if signals nontrivial. | For each candidate: read README + recent commit activity + dep count + license + community signals (stars, last release). Rule 9 verdict ADOPT/REJECT with reason. | Side-by-side table of candidates with verdict + cited URL snapshots; one ADR Recommendation per verdict |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q1 | Covered |
| Dependencies | Q2 | Covered |
| Tools | Q3 | Covered |
| Techniques | Q4, Q5, Q6 | Covered |
| Prior art | Q7, Q8 | Covered |

**Coverage: 5/5 corners covered (100%)**

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | `.claude/knowledge-base/references/{project}/{path}` declared in Fase A exists | Mark Qx BLOCKED with reason "path not found", continue |
| Per-question Fase A budget | Fase A returned at least one hotspot OR 3 query-variant retries attempted | After 3 retries with empty results, mark Qx BLOCKED with reason "Fase A exhausted"; continue |
| After answering Qx | Blueprint section under Qx has at least one citation | Re-iterate Qx (1 retry max) |
| Mid-loop sanity | Total citations (local + URL snapshots) ≥ 1 per 200 words of blueprint prose | Add citations to under-cited paragraphs (1 retry max) |
| Per-project time budget | Project time budget not exhausted | When exhausted, mark all remaining Qx for that project BLOCKED with reason "budget exhausted"; advance |
| URL allowlist (Q8 only) | Every URL cited has domain in `.claude/rules/discover-web-allowlist.txt` | Refuse citation; either add domain with rationale to allowlist OR drop the URL |
| Snapshot integrity (Q8 only) | Every URL cited has a matching `discoveries/snapshots/r1-4-retrievers/{sha256}.md` file | Refuse citation until snapshot is written |
| Rule 9 verdict (Q8 only) | Each candidate lib has explicit ADOPT/REJECT/DEFER verdict in blueprint | Refuse promise; require verdict |
| Before promising complete | All 5 coverage corners have populated sections; Q4+Q5+Q6 yield at least 3 distinct r2r citations each | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All 8 research questions answered OR explicitly marked BLOCKED with reason
- [ ] All 5 coverage corners have populated sections in the blueprint
- [ ] Every local citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path (verified via `Path.exists()` by `/discover-confidence`)
- [ ] Every URL citation has matching snapshot at `discoveries/snapshots/r1-4-retrievers/{sha256}.md` AND originates from a domain in `discover-web-allowlist.txt`
- [ ] Q8 yields explicit ADOPT/REJECT/DEFER verdict per candidate library
- [ ] At least 5 ADR proposals in the blueprint Recommendations section (one per architectural decision A-E listed in Objective)
- [ ] Cross-cutting comparison table covers r2r + supavec + pgvector-node baseline
- [ ] Time budget respected per project (r2r 2h, supavec 1h, prior_art 1h)
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/r1-4-retrievers-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations (local OR URL — both verified)
- [ ] Coverage Matrix 100% covered (5/5 corners)
- [ ] ADRs reference at least one principle from project rules (architecture.md DIP boundaries, testing.md integration depth, Inquebrável Rule 9 Não Reinvente, Rule 13.5 DIP)
- [ ] All snapshots committed under `.claude/knowledge-base/discoveries/snapshots/r1-4-retrievers/`
