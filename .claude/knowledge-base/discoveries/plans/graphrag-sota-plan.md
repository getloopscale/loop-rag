# Discovery Plan: GraphRAG for theo-rag — pgvector-native, no-Neo4j entry point

> **Version 1.0** — Investigate how the mature GraphRAG reference implementations build, store, and query a knowledge graph, to decide whether theo-rag should add a graph-retrieval mode and — if so — the lowest-cost pgvector-native variant that plugs behind the existing `Retriever` DIP port WITHOUT a Neo4j dependency. In scope: `graphrag` (MS canonical), `lightrag` (pgvector + Apache AGE, incremental), `cocoindex` (incremental indexing substrate), `llama-index` (PropertyGraphIndex retrievers). Informational only: `hipporag`, `r2r`. Output: a technical blueprint that answers "which query class graph wins at, at what indexing cost, and what the pgvector-native shape looks like" with an eval plan that must PROVE the gain before any implementation.

**Slug:** `graphrag-sota`
**Owner:** paulohenriquevn
**Created:** 2026-07-10
**Time budget:** 8h (per-project breakdown in ADR D1)

## Context

theo-rag today is a chunk+vector RAG primitive: pgvector HNSW, three retrievers (vector / keyword-FTS / hybrid-RRF), a cross-encoder reranker, CRAG (corrective) and Self-RAG (groundedness) answer defenses, behind clean DIP ports (`Retriever`, `Embedder`, `LlmProvider`, `Reranker`, `Grader`, `Chunker`) — with **zero entity/graph extraction** (baseline mapped this session; `packages/core/src/domain/retrievers/types.ts` is the port a graph retriever would implement). The ROADMAP-v4 connector catalogue just shipped (v0.0.0-rc.67), so the corpus breadth grows — which is exactly when *global/relational* queries ("what are the themes across all these sources?") start to matter and pure top-k vector retrieval structurally cannot answer them.

The trigger is a SOTA-level ask from the owner. The honest risk (surfaced from the 2025 empirical study *When to Use Graphs in RAG*, arXiv:2506.05690) is that GraphRAG **frequently underperforms vanilla RAG** outside global/multi-hop workloads — so this discovery must produce not just a design but the *evidence method* that decides whether the gain is real for theo-rag's query class. This plan complies with `rules/architecture.md` (any borrowed pattern must respect the DIP `Retriever` boundary and the pgvector-native storage stance) and `rules/testing.md` (any borrowed test technique must fit the unit/integration pyramid; graph storage is an integration boundary against real Postgres).

## Objective

Enable a go/no-go decision — and, if go, the exact pgvector-native shape — for adding a GraphRAG retrieval mode to theo-rag, backed by cited evidence from four reference implementations. Measurable success criteria for the blueprint:

- [ ] All 7 research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table populated for every in-scope reference project (graphrag / lightrag / cocoindex / llama-index)
- [ ] Recommendations section provides at least one concrete decision proposal per research question, including a proposed pgvector-native schema (`entities`, `graph_edges`) and the recursive-CTE vs cypher traversal choice
- [ ] An explicit eval-plan proposal (what query set + metric proves the graph gain over the current hybrid+rerank baseline) — the blueprint is not SHIPPABLE without it
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/graphrag/` | `graphrag/tests/unit/indexing/`, `graphrag/docs/index/`, `graphrag/docs/query/`, `graphrag/pyproject.toml` | Canonical GraphRAG method (extract → Leiden communities → map-reduce query) + its indexing-cost + dependency profile |
| `.claude/knowledge-base/references/lightrag/` | `lightrag/lightrag/kg/postgres_impl.py`, `lightrag/lightrag/operate.py`, `lightrag/tests/kg/postgres_impl/`, `lightrag/tests/kg/test_graph_storage.py`, `lightrag/Dockerfile.postgres` | The only mature OSS with pgvector + Postgres (Apache AGE) graph storage + incremental upsert — the closest analog to a pgvector-native theo-rag design |
| `.claude/knowledge-base/references/cocoindex/` | `cocoindex/examples/docs_to_knowledge_graph/` | Incremental/delta re-indexing substrate — the continuous-ingestion multi-tenant concern |
| `.claude/knowledge-base/references/llama-index/` | `llama-index/llama-index-core/llama_index/core/indices/property_graph/sub_retrievers/` | Query-time graph retrieval routing (text-to-cypher vs template traversal vs synonym expansion) — informs the recursive-CTE choice |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `.claude/knowledge-base/references/hipporag/`, `.claude/knowledge-base/references/r2r/` | Informational-only (ADR D2): PageRank-over-KG (hipporag) and a full competing RAG engine (r2r) are context, not the pgvector-native technique we would borrow. Deep-dive deferred to a follow-up slug if the blueprint recommends a PageRank ranker. |
| `.claude/knowledge-base/references/*/docs/` except graphrag `docs/index` + `docs/query` | Marketing/tutorial docs are not source of truth; the two graphrag docs dirs are the method's authoritative prose. |
| `.claude/knowledge-base/references/*/**/{build,dist,.venv,node_modules}/` | Build artifacts |
| Any GraphRAG variant NOT cloned into `.claude/knowledge-base/references/` (LazyGraphRAG, fast-graphrag) | Cross-Project Rule: never claim a feature without reading source. LazyGraphRAG has no OSS module; it enters the blueprint only as a cited design *idea* (deferred-LLM indexing), never as a source-backed claim. |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** graphrag: 3h, lightrag: 3h, cocoindex: 1h, llama-index: 1h. hipporag + r2r: 0h (out of deep scope).

**Rationale:** lightrag is the closest analog (pgvector + Postgres graph, incremental) so it gets equal depth to the canonical graphrag; cocoindex and llama-index are targeted single-question dives (incremental substrate; query routing). Evidence: the baseline map showed theo-rag's storage is pgvector-native and its retrieval is behind a DIP port, so the highest-value references are the ones that keep the graph *in Postgres* (lightrag) rather than the Neo4j-first ones.

**Alternatives considered:** equal split across all six (dilutes the two that matter); single graphrag deep-dive (misses the pgvector-native evidence that is the whole point).

**Stop condition — per question (mandatory):** When a question's Fase A returns empty matches after 3 consecutive retries with different query variants (pattern → kind-based → alternate path → broader scope), mark the question BLOCKED with reason "Fase A exhausted — no hotspots found" and continue. Do NOT pad with unrelated hotspots.

**Stop condition — per project (mandatory):** When a project's time budget is exhausted with questions still pending, mark them BLOCKED with reason "budget exhausted" and continue. If every remaining question is `done` or honestly `blocked`, emit `<promise>BLUEPRINT_BLOCKED</promise>` (never `BLUEPRINT_COMPLETE` from a blocked state).

**Anti-pattern:** NEVER fabricate Fase B answers to close a question whose Fase A was exhausted (Unbreakable Rule 3).

**Consequences:** the halt-loop stops on a project at budget exhaustion; blocked questions surface in the blueprint's `## Blocked questions` section as next-discovery seed.

### D2 — Investigation depth + informational-only references

**Decision:** Read the in-scope files end-to-end (they are small, focused modules); grep-then-read for the graphrag indexing tests. hipporag/r2r are informational context only — cited from memory/landscape, NOT deep-read (deferred).

**Rationale:** the borrowed technique is storage + traversal + incremental-upsert shape, which lives in specific files (postgres_impl.py, operate.py, the graphrag indexing tests). A full end-to-end read of graphrag's Python engine would blow the budget for no decision value — the tests + docs encode the method's contract more cheaply. Honors YAGNI (`CLAUDE.md § 11`): we read exactly what decides the go/no-go, not the whole engine.

**Consequences:** trade-off explicit — if the blueprint later recommends a PageRank ranker (hipporag's technique), a follow-up discovery slug deep-reads hipporag; this plan does not.

### D3 — Eval-method is a first-class deliverable

**Decision:** the blueprint MUST propose an eval method (query set stratified by class — local-fact / global-sensemaking / multi-hop — plus the metric that compares a graph retriever against the current hybrid+rerank baseline), sourced from how the references benchmark (graphrag docs/query, lightrag eval).

**Rationale:** the 2025 empirical finding (GraphRAG often loses outside relational queries) makes "prove before build" non-negotiable — otherwise we build an expensive index for a gain we cannot demonstrate. This is the KISS/YAGNI guard against a speculative graph engine.

**Consequences:** a blueprint without an eval-method section is capped below SHIPPABLE at `/discover-confidence`.

## Research Questions

- **Fase A (broad, ast-grep/grep)** — hotspot map: where to look, how many, what kind.
- **Fase B (deep, Read)** — read each hotspot, capture intent + edge-cases + line-exact citation.

| # | Question | Corner | Reference project(s) | Fase A (broad — map) | Fase B (deep — Read at each hotspot) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does MS GraphRAG build the graph and detect communities (extract_graph → cluster_graph via Leiden → create_communities), and what does that imply for per-chunk LLM indexing cost? | techniques | `.claude/knowledge-base/references/graphrag/` | Grep the indexing test dir: `.claude/knowledge-base/references/graphrag/tests/unit/indexing/test_cluster_graph.py`, `test_create_communities.py`, `test_finalize_graph.py` (list the pipeline steps they assert) | Read those tests + `graphrag/docs/index/` prose end-to-end; capture the ordered pipeline steps + where the LLM is invoked | Ordered pipeline diagram (extract→cluster→communities→summaries) + LLM-invocation points, cited `path:line` per step |
| Q2 | How does LightRAG store a knowledge graph in Postgres WITHOUT Neo4j — what entity/edge schema + which index types (pgvector + Apache AGE)? | techniques | `.claude/knowledge-base/references/lightrag/` | Grep `.claude/knowledge-base/references/lightrag/lightrag/kg/postgres_impl.py` for table/DDL definitions (CREATE TABLE, AGE, `graph`, `entity`, `edge`) | Read the postgres KG storage class end-to-end; capture the table set, PK/FK, vector column, and whether AGE is required or optional | Schema description (tables + columns + indexes) + the pgvector/AGE dependency verdict, cited `path:line` |
| Q3 | How is a query routed at retrieval time — dual-level local/global (LightRAG) vs text-to-cypher / template traversal / synonym expansion (llama-index)? Which routing wins which query class? | techniques | `.claude/knowledge-base/references/lightrag/`, `.claude/knowledge-base/references/llama-index/` | Grep `lightrag/lightrag/operate.py` for the retrieval mode functions (local/global/hybrid keywords); list `llama-index/.../property_graph/sub_retrievers/*.py` | Read the lightrag retrieval-mode branches + the llama-index `text_to_cypher.py`, `cypher_template.py`, `llm_synonym.py`, `base.py`; compare how each turns a question into a graph traversal | Side-by-side routing table (mode → traversal method → query class it targets) + citations; a recursive-CTE-vs-cypher recommendation |
| Q4 | Does graph construction REQUIRE Neo4j or a heavy graph lib (leiden/graspologic), or can it run in-process / in-Postgres? What are the version pins? | deps | `.claude/knowledge-base/references/graphrag/`, `.claude/knowledge-base/references/lightrag/` | Grep `.claude/knowledge-base/references/graphrag/pyproject.toml` and `.claude/knowledge-base/references/lightrag/Dockerfile.postgres` for graph/cluster/vector dependencies (text-shape — Fase A is the grep itself) | Read each dependency block in context; note which are mandatory vs optional storage backends | Dependency table (lib → version → mandatory? → Neo4j-free?) proving (or refuting) the no-Neo4j claim, cited |
| Q5 | How is INCREMENTAL / delta re-indexing handled for continuous ingestion (cocoindex delta model; LightRAG upsert path), given theo-rag's multi-tenant continuous sync? | tools | `.claude/knowledge-base/references/cocoindex/`, `.claude/knowledge-base/references/lightrag/` | Glob + read `.claude/knowledge-base/references/cocoindex/examples/docs_to_knowledge_graph/main.py` (text-shape); grep `lightrag/lightrag/operate.py` for upsert/merge/dedup of entities | Read the cocoindex flow definition + the lightrag entity-merge path; capture how re-ingesting a changed doc updates (not duplicates) graph nodes/edges | Incremental-update model per project (what triggers re-index, how nodes are merged/versioned) + citations; a verdict on fit with theo-rag M11 sha-dedup |
| Q6 | How does MS GraphRAG test its indexing pipeline (fixtures, what's asserted, real vs stubbed LLM)? | tests | `.claude/knowledge-base/references/graphrag/` | List `.claude/knowledge-base/references/graphrag/tests/unit/indexing/*.py` and `graphrag/tests/integration/storage/` | Read the indexing + storage tests; capture fixture shape, whether the LLM is stubbed, and what invariants are asserted | Test-pattern table (test → fixture → LLM stubbed? → invariant) + citations; a note on how theo-rag would test a graph stage hermetically |
| Q7 | How does LightRAG test its Postgres KG storage against a REAL Postgres (the integration boundary theo-rag cares about)? | tests | `.claude/knowledge-base/references/lightrag/` | List `.claude/knowledge-base/references/lightrag/tests/kg/postgres_impl/` and read `lightrag/tests/kg/test_graph_storage.py` | Read the postgres storage tests; capture how they bring up Postgres, what graph operations they assert, and deferred-vector handling (`test_postgres_vector_deferred.py`) | Integration-test pattern (setup → operations asserted → teardown) + citations; a mapping to theo-rag's `*-isolation-pg.integration.test` convention |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q6, Q7 | Covered |
| Dependencies | Q4 | Covered |
| Tools | Q5 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)**

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | Every `.claude/knowledge-base/references/{project}/{path}` declared in the question's Fase A exists | Mark Qx BLOCKED with reason "path not found", continue |
| Per-question Fase A budget | Fase A returned ≥ 1 hotspot OR 3 query-variant retries attempted | After 3 empty retries, mark Qx BLOCKED "Fase A exhausted"; continue |
| After answering Qx | Blueprint section under Qx has ≥ 1 citation to `.claude/knowledge-base/references/` | Re-iterate Qx (1 retry max) |
| Mid-loop sanity | Total reference citations ≥ 1 per 200 words of blueprint prose | Add citations to under-cited paragraphs (1 retry max) |
| Per-project time budget | Project budget not exhausted | On exhaustion, mark remaining Qx for that project BLOCKED "budget exhausted"; advance |
| Before promising complete | All 4 coverage corners populated AND the eval-method section (D3) is present | Refuse promise, continue iterating |

## Acceptance Criteria

- [ ] All 7 research questions answered OR explicitly marked BLOCKED with reason
- [ ] All four coverage corners have populated sections in the blueprint
- [ ] Every citation in the blueprint points to a real `.claude/knowledge-base/references/{...}` path
- [ ] At least one ADR section in the blueprint synthesizes decisions (incl. the pgvector-native schema proposal + recursive-CTE-vs-cypher choice)
- [ ] The eval-method section (D3) proposes a stratified query set + metric vs the current hybrid+rerank baseline
- [ ] Time budget respected per project
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS
- [ ] Blueprint saved at `.claude/knowledge-base/discoveries/blueprints/graphrag-sota-blueprint.md`

## Global Definition of Done

- [ ] All phases completed (plan → edge-cases → plan-confidence → execute → confidence → improve if needed → confidence re-score)
- [ ] Final `/discover-confidence` verdict recorded in the blueprint header
- [ ] No fabricated citations
- [ ] Coverage Matrix 100% covered
- [ ] ADRs reference at least one project rule (`architecture.md` DIP `Retriever` boundary, `testing.md` integration pyramid) or principle (KISS/YAGNI for the "prove-before-build" eval gate)
