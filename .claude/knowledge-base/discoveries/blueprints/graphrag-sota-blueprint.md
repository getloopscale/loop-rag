# Blueprint: GraphRAG for theo-rag — pgvector-native, no-Neo4j entry point

> **Slug:** `graphrag-sota` · **Owner:** paulohenriquevn · **Created:** 2026-07-10 · **Cycle:** discover-execute
> **`/discover-confidence` verdict:** `SHIPPABLE` (score 98.2, 0 hard caps, 0 fabricated citations, 4/4 coverage corners) → recommendation **GO-STAGED** (build the eval harness + a plain-pgvector entity/edge store FIRST; gate the graph-traversal engine behind a proven win).

**Executive summary.** Four mature references converge on the same shape: a GraphRAG index is *entities + relationships + (optionally) hierarchical communities*, and **none of the graph-*build* steps require Neo4j** — MS `graphrag` clusters with `graspologic-native` + `networkx` in-process and writes to `lancedb`/parquet (`graphrag/packages/graphrag/pyproject.toml:46,48`), and `lightrag` keeps entity/relation **vectors** in plain pgvector tables (`lightrag/lightrag/kg/postgres_impl.py:8019-8046`). The two costly things are both **LLM-driven and both at index time**: per-chunk entity/relationship extraction ("roughly 75% of indexing cost" — `graphrag/docs/index/methods.md:44`) and per-community report summarization. `lightrag`'s dual-level retrieval (`operate.py:4408-4442`) shows the key architectural move that fits theo-rag with zero pipeline rewrite: **retrieval starts as a pgvector cosine search over entity/relation embeddings, then expands one bounded hop through the graph** (`operate.py:5163-5201`) — i.e., the graph is a re-ranking/expansion layer over the vector store we already have, not a replacement. The honest risk (plan Context, arXiv:2506.05690) is that GraphRAG loses to vanilla hybrid+rerank outside global/multi-hop questions, so the load-bearing deliverable here is **D3 (an eval that must prove the gain before we build the traversal engine)**. Recommendation: build a plain-pgvector `entities`/`graph_edges` store behind the existing `Retriever` DIP port, use a **cheap NLP/co-occurrence extraction path** to control cost (borrow FastGraphRAG's idea — `graphrag/docs/index/methods.md:20-33`), and use a **recursive CTE** (not cypher/AGE) for the 1-2 hop expansion — deferring Apache AGE unless a deep-traversal query class proves it necessary.

## Context

theo-rag is a chunk+vector RAG primitive (pgvector HNSW; vector / keyword-FTS / hybrid-RRF retrievers; cross-encoder reranker; CRAG + Self-RAG defenses) behind clean DIP ports, with **zero entity/graph extraction today** — the graph retriever would implement the existing `Retriever` port at `packages/core/src/domain/retrievers/types.ts`. The ROADMAP-v4 connector catalogue just shipped (v0.0.0-rc.67), growing corpus breadth — exactly when global/relational queries start to matter and top-k vector retrieval structurally cannot answer them. This blueprint investigates four mature references (`graphrag`, `lightrag`, `cocoindex`, `llama-index`) to decide the go/no-go and the pgvector-native shape, per the discovery plan `.claude/knowledge-base/discoveries/plans/graphrag-sota-plan.md`. The honest trigger-risk (arXiv:2506.05690) is that GraphRAG frequently loses to vanilla RAG outside global/multi-hop workloads, so an eval that proves the gain is a first-class deliverable (D3).

## Objective

Enable a GO / NO-GO / GO-STAGED decision — and, if go, the exact pgvector-native shape — for a GraphRAG retrieval mode in theo-rag, backed by cited evidence from the four references across the four coverage corners (Integration Tests, Dependencies, Tools, Techniques), with a concrete proposed schema (`graph_entities` / `graph_edges`), a traversal choice (recursive CTE vs cypher/AGE), a cost-control indexing strategy, and the eval method that must precede any build.

## Coverage Corner 1 — Integration Tests

**Q6 — how MS GraphRAG tests indexing hermetically.** The indexing pipeline is tested as **pure async functions over in-memory fake tables with the LLM entirely absent** — the tests exercise the deterministic graph algebra (clustering, degree, community aggregation), never the extraction LLM.

- `graphrag/tests/unit/indexing/test_cluster_graph.py:38-83` — Leiden clustering is tested on tiny synthetic edge DataFrames (`_make_edges`), asserting community count, LCC filtering (`use_lcc=True`), and **determinism under a fixed `seed`** (`:154-167`). The LLM is never invoked; clustering is a pure graph operation.
- `graphrag/tests/unit/indexing/test_cluster_graph.py:249-295` — a **golden-file regression**: `cluster_graph` on `tests/verbs/data/relationships.parquet` must produce exactly `122` clusters with a pinned per-level distribution `{0: 23, 1: 65, 2: 32, 3: 2}`. Behavioral change during refactor is caught immediately.
- `graphrag/tests/unit/indexing/test_create_communities.py:26-85` — `FakeTable`/`FakeEntitiesTable` are in-memory async-iterable stand-ins collecting written rows; `create_communities` is run with fake storage and its output asserted against the same golden parquet (`:527-561`), including the **cross-community relationship exclusion** invariant (`:344-377` — a relationship spanning two communities appears in neither).
- `graphrag/tests/unit/indexing/test_finalize_graph.py:103-166` — `_build_degree_map` asserted on triangle/star/duplicate/reversed-edge topologies; **undirected dedup** (`(A,B)==(B,A)` → one edge, `:138-145`) and `combined_degree = deg(src)+deg(tgt)` (`:276-291`) are the invariants.
- `graphrag/tests/integration/storage/test_factory.py:29-40` + `test_file_storage.py:17-59` — storage is a `StorageFactory` with a registry (`register_storage`, `create_storage`); the blob/cosmos backends are `@pytest.mark.skip`'d for lack of an emulator, and file storage runs against a real temp fixture dir. **Takeaway:** the graph algebra is unit-tested hermetically (no LLM, no DB); the storage adapter is tested behind a factory with real-fixture file I/O and skipped cloud backends.

**Q7 — how LightRAG tests its Postgres KG.** LightRAG splits its Postgres tests into two tiers: (a) **cypher/SQL-generation unit tests with a mocked `asyncpg` connection**, and (b) a **real-Postgres end-to-end** program selected by env config.

- `lightrag/tests/kg/postgres_impl/test_postgres_vector_deferred.py:55-110` — `_make_storage` builds `PGVectorStorage` with a `MagicMock()` db and a `CountingEmbed` stub; it asserts the **deferred-embedding buffering contract** (upserts buffer in `_PendingPGVectorDoc`, embed + persist only at `finalize()`), capturing `executemany` args off a fake connection (`:79-84`). LLM/embedding is stubbed; DB is mocked — this is a unit test of the write contract, not real PG.
- `lightrag/tests/kg/postgres_impl/test_postgres_upsert_edge_cypher.py:29-147` — `make_graph_storage()` constructs `PGGraphStorage` via `__new__` with a mocked db and asserts the **generated AGE Cypher**: upsert uses `DELETE`+`CREATE` not `SET` (`:79-102`), `MATCH` ids are **parameterized** (`:130-147`, injection-safe), and writes take an **advisory lock keyed by graph name** (`:147-206`) for cross-tenant write isolation.
- `lightrag/tests/kg/test_graph_storage.py:33-120` — the **real-backend** program: it reads `LIGHTRAG_GRAPH_STORAGE` from `.env` (`:73`), verifies the impl + required env vars (`:77-93`), dynamically imports the storage class (`:96-106`), and runs the same suite against NetworkX / Neo4j / **PGGraphStorage** / Memgraph. `test_graph_basic` (`:168-260`) asserts upsert_node/upsert_edge/get_node/get_edge + **undirected edge symmetry** (`get_edge(n2,n1)` returns the same, `:260`); `test_graph_advanced` (`:297-480`) asserts `edge_degree` symmetry (`:386-396`), `get_node_edges`, `get_knowledge_graph("*", max_depth=2, max_nodes=10)` bounded traversal (`:449`), and `delete_node` (`:474-480`).

**Mapping to theo-rag's convention.** theo-rag already runs real-PG boundary tests as `*-isolation-pg.integration.test.ts` (e.g. `packages/api/tests/integration/salesforce-connector-isolation-pg.integration.test.ts`, `packages/api/tests/integration/elements-pg.integration.test.ts`). A graph stage would follow the same split lightrag uses: **(1)** pure-function unit tests for the graph algebra (entity merge, edge dedup, degree, recursive-CTE result shape) with a stubbed embedder — the `graphrag/tests/unit/indexing` model; **(2)** a `graph-store-isolation-pg.integration.test.ts` that upserts entities/edges into a real pgvector Postgres and asserts cross-`workspace_id` isolation + the bounded-traversal contract from `test_graph_storage.py:449` — matching `rules/testing.md § 2` (graph storage is an integration boundary against real Postgres, DIP-injected).

## Coverage Corner 2 — Dependencies

**Q4 — is graph build Neo4j-free? Version pins.** Verdict: **YES for the build; graph *traversal* is where a backend choice appears.**

| Library | Version pin | Role | Mandatory? | Source |
|---|---|---|---|---|
| `graspologic-native` | `~=1.2` | Leiden hierarchical clustering (Rust-native) | Mandatory for MS-GraphRAG communities | `graphrag/packages/graphrag/pyproject.toml:46` |
| `networkx` | `~=3.4` | In-process graph model for clustering | Mandatory (MS) | `graphrag/packages/graphrag/pyproject.toml:48` |
| `nltk` | `~=3.9` | Noun-phrase extraction (FastGraphRAG path) | Optional (cheap-extraction path) | `graphrag/packages/graphrag/pyproject.toml:49` |
| `spacy` | `~=3.8` | Semantic/CFG noun-phrase extraction | Optional (FastGraphRAG) | `graphrag/packages/graphrag/pyproject.toml:54` |
| `lancedb` | `~=0.24.1` | Default vector store for embeddings | Swappable | `graphrag/packages/graphrag-vectors/pyproject.toml:38` |
| `pyarrow` | `~=22.0` | Parquet table I/O (graph tables) | Mandatory (MS) | `graphrag/packages/graphrag-vectors/pyproject.toml:40` |
| **Neo4j** | — | — | **ABSENT from graphrag deps** | (grep of `graphrag/packages/*/pyproject.toml` returns no `neo4j`) |
| pgvector (`vector` ext) | image `pgvector/pgvector:pg18-trixie` | Entity/relation embedding columns | Mandatory (lightrag PG) | `lightrag/Dockerfile.postgres:19,38` |
| Apache AGE | built from `release/PG18/1.7.0` | Graph traversal via Cypher-in-Postgres | **Mandatory only for lightrag's PGGraphStorage**, `shared_preload_libraries=age` | `lightrag/Dockerfile.postgres:13,39,43` |

**PROOF / REFUTATION.** graphrag's MIT-licensed `graphrag` package (`graphrag/packages/graphrag/pyproject.toml:24`) lists `graspologic-native`, `networkx`, `nltk`, `spacy`, `pyarrow`, `lancedb` and **no Neo4j** — the entire extract→cluster→communities build runs in-process; the graph "database" is parquet tables. **So "graph build needs no Neo4j" is PROVEN by graphrag.** lightrag *does* use a graph engine for traversal, but it is **Apache AGE inside Postgres, not Neo4j** (`lightrag/Dockerfile.postgres:13`) — and critically, lightrag's **entity/relation vectors live in plain pgvector tables** (`postgres_impl.py:8019-8046`), separate from the AGE graph. The AGE requirement is confined to `PGGraphStorage`'s multi-hop cypher traversal (`postgres_impl.py:5925`, `6021-6047` `create_graph`), which theo-rag can replace with a recursive CTE (see D1). **Honest caveat:** cocoindex's KG example *does* target Neo4j (`cocoindex/examples/docs_to_knowledge_graph/main.py:7,44,68`) — but that is the connector it chose for the example, not a requirement of its incremental substrate; we borrow the delta *model*, not the backend.

## Coverage Corner 3 — Tools

**Q5 — incremental / delta re-indexing; fit with theo-rag M11 sha-dedup.**

**cocoindex — declarative reconciliation with stable-hash identity.** cocoindex models the pipeline as declared *target states*; the engine diffs against the previous run and applies the minimal create/update/delete (`cocoindex/AGENTS.md § How syncing works`). Two mechanisms make re-ingest UPDATE-not-DUPLICATE:
- `@coco.fn(memo=True)` on `process_file` / `extract_summary` / `extract_relationships` (`cocoindex/examples/docs_to_knowledge_graph/main.py:179,194,214`) — **editing one doc re-extracts only that doc**; unchanged docs are skipped (memoized on input+code).
- `generate_id((subject, predicate, object))` (`main.py:253`) — the edge PK is a **stable hash of the triple**, so the same relationship always maps to one edge (`main.py:100-108`); Entity PK is the concept `value` (`main.py:96-98`), so the same concept from N docs collapses to one node. Deletion of a source doc auto-cleans its target states (`cocoindex/AGENTS.md § How syncing works`).

**lightrag — merge-by-name upsert.** `_merge_nodes_then_upsert(entity_name, ...)` (`operate.py:2008`) reads the existing node by name (`get_node(entity_name)`, `:2028`), **unions** the existing `description`/`source_id`/`file_path` with the new fragments (split/join on `GRAPH_FIELD_SEP`, `:2049-2057`), dedups descriptions (`:2149-2167`), picks entity_type by majority (`:2141-2147`), and re-upserts. Re-summarization via LLM is **conditional** — `_handle_entity_relation_summary` (`:2184`) only calls the LLM when the merged description list is large enough, otherwise it just concatenates (a query-independent second LLM cost, honestly noted).

**Fit with theo-rag M11 sha-dedup.** theo-rag already does idempotent upsert at the chunk layer: `ON CONFLICT (document_id, index) DO UPDATE` for chunks and `ON CONFLICT (chunk_id, provider, model) DO NOTHING` for embeddings (`packages/core/src/domain/pipeline/_internal/insert-chunks-embeddings.ts:80,104`), plus a `sha256_hash` content column with a partial index (`packages/core/src/infrastructure/db/migrations/meta/0006_snapshot.json:599-667`). This is **exactly the cocoindex/lightrag pattern one layer down**: a graph store would add `graph_edges` with a natural key `(workspace_id, src, dst, type)` and upsert `ON CONFLICT ... DO UPDATE SET source_chunk_ids = array_union(...)` — reusing theo-rag's existing sha-dedup as the *trigger* (a chunk whose `sha256_hash` is unchanged never re-enters extraction; a changed chunk re-extracts and merges its entities/edges by natural key, never duplicating). **Verdict: strong fit** — the delta model is idempotent-upsert-by-natural-key, which theo-rag already practices; graph extraction plugs in behind the same sha gate.

## Coverage Corner 4 — Techniques

### Q1 — MS GraphRAG build pipeline + LLM cost driver

Ordered pipeline (from `graphrag/docs/index/default_dataflow.md:19-52` and the tests that pin each stage):

1. **Compose TextUnits** — chunk documents (`default_dataflow.md:54-58`, default 1200 tokens; FastGraphRAG uses 50-100 for a denser co-occurrence graph, `methods.md:33`).
2. **Graph Extraction** — **per-chunk LLM call**: extract entities (title/type/description) + relationships (source/target/description) from each TextUnit (`default_dataflow.md:108-112`; `methods.md:9-10`). Subgraphs are merged by `(title,type)` / `(source,target)` into description arrays.
3. **Graph Summarization** — **per-entity + per-relationship LLM call**: collapse each description array into one summary (`default_dataflow.md:114-116`; `methods.md:11-12`).
4. **Community Detection** — **Hierarchical Leiden**, recursive clustering to a size threshold, deterministic under seed (`default_dataflow.md:136-138`; `test_cluster_graph.py:257-278` pins output). Output tuple = `(level, community_id, parent, node_list)` (`test_cluster_graph.py:190-202`), level-0 → `parent=-1`.
5. **Create Communities** — aggregate entity_ids/relationship_ids/text_unit_ids per community, **intra-community edges only** (`test_create_communities.py:295-377`).
6. **Community Summarization** — **per-community LLM call**: generate a report per community at every level (`default_dataflow.md:158-160`; `methods.md:14`).
7. **Finalize + Embed** — degree enrichment (`test_finalize_graph.py:370-412`) then embed entity descriptions, text units, community reports (`default_dataflow.md:170-182`).

**LLM-invocation points = cost driver.** LLM is called in steps 2, 3, 6 (extraction, summarization, community reports). MS states **"graph extraction … roughly 75% of indexing cost"** (`methods.md:44`). This is O(n_chunks) + O(n_communities) LLM calls at index time — the expensive thing we must control (D2).

### Q2 — pgvector-native entity/edge schema (LightRAG anchor)

LightRAG keeps **two separate storage layers**, and only the second needs a graph engine:

- **Vector layer (plain pgvector, no AGE):**
  - `LIGHTRAG_VDB_ENTITY(id VARCHAR, workspace VARCHAR, entity_name VARCHAR(512), content TEXT, content_vector VECTOR(dimension), chunk_ids VARCHAR(255)[], file_path TEXT, PRIMARY KEY (workspace, id))` — `postgres_impl.py:8019-8031`.
  - `LIGHTRAG_VDB_RELATION(id, workspace, source_id VARCHAR(512), target_id VARCHAR(512), content, content_vector VECTOR(dimension), chunk_ids VARCHAR(255)[], PRIMARY KEY (workspace, id))` — `postgres_impl.py:8033-8046`.
  - PK is composite `(workspace, id)` — **workspace-scoped isolation baked into the PK**. `source_id`/`target_id` are **entity names, not FKs** (denormalized by name); `chunk_ids[]` is the source-chunk backpointer. HNSW-halfvec cosine index (`postgres_impl.py:217-219,784-800`).
- **Graph layer (Apache AGE):** `PGGraphStorage` creates a **per-workspace AGE graph** (`create_graph(workspace_namespace)`, `postgres_impl.py:6021-6033`) with cypher traversal (`get_knowledge_graph`, `edge_degree`, `get_node_edges`). This is the part theo-rag can replace with a recursive CTE (D1).

The nuance: **vector retrieval never touches AGE** — it queries `LIGHTRAG_VDB_ENTITY.content_vector` with pgvector cosine (`operate.py:5163`). AGE is used only for the *expansion* step (`get_nodes_batch` / `node_degrees_batch` / edge-map, `operate.py:5174-5197`).

### Q3 — query routing: dual-level (LightRAG) vs cypher/template/synonym (llama-index)

**LightRAG dual-level routing** (`operate.py:3845-3856`, `4367-4442`): a query is split by the LLM into **hl_keywords** (high-level, thematic) and **ll_keywords** (low-level, specific), and `mode ∈ {local, global, hybrid, mix, naive}` selects the retrieval branch:

| Mode | Branch | Traversal method | Query class it targets | Citation |
|---|---|---|---|---|
| `local` | `_get_node_data(ll_keywords, entities_vdb)` | pgvector cosine on **entity** embeddings → 1-hop edge expansion | Local facts about specific entities | `operate.py:4408-4415`, `5163-5201` |
| `global` | `_get_edge_data(hl_keywords, relationships_vdb)` | pgvector cosine on **relationship** embeddings → connected entities | Global/thematic sensemaking | `operate.py:4417-4424` |
| `hybrid`/`mix` | both above (+ vector chunks in `mix`) | entity + relation vector search, merged | Mixed / multi-hop | `operate.py:4426-4442` |
| `naive` | vector chunks only | plain top-k (no graph) | Baseline (== theo-rag today) | `operate.py:3853-3856` |

**The load-bearing observation:** every graph branch **starts with a pgvector cosine search**, then expands one bounded hop via the graph (`_get_node_data` → `entities_vdb.query()` → `get_nodes_batch` → `_find_most_related_edges_from_entities`, `operate.py:5163-5201`). The graph is a *seeded, bounded-depth expander over the vector store*, not an independent traversal engine.

**llama-index PropertyGraph sub-retrievers** — three query→traversal strategies, all behind one `BasePGRetriever` abstract (`retrieve_from_graph` + source-text stitching, `base.py:143-165`):
- `TextToCypherRetriever` (`text_to_cypher.py:137-149`) — 1 LLM call generates a full Cypher query against the store schema, executed via `structured_query`. **Requires `supports_structured_queries`** and carries an explicit security caveat ("Executing arbitrary cypher has its risks … read-only roles, sandboxed env", `text_to_cypher.py:39-42`).
- `CypherTemplateRetriever` (`cypher_template.py:52-62`) — a **fixed, parameterized** Cypher query; the LLM only fills typed params via `structured_predict` (`:55`). Safer (no arbitrary query generation) but still needs a cypher-capable store.
- `LLMSynonymRetriever` (`llm_synonym.py:119-129`) — LLM expands the query into keywords (`:18-27`), looks up nodes by id, then `get_rel_map(depth=path_depth)` does a **bounded-depth traversal** (`:96-104`) — **no cypher required**; `path_depth=1` default (a triple).

**Recursive-CTE vs cypher recommendation.** For a pgvector product, **recursive CTE wins** (see D1). Rationale from two references: (1) lightrag's actual retrieval only needs a **1-hop bounded expansion off vector-seeded entities** (`operate.py:5197`) — not arbitrary graph patterns; a `WITH RECURSIVE ... UNION ... WHERE depth < N` over a plain `graph_edges` table expresses that natively in SQL. (2) llama-index's `LLMSynonymRetriever` proves the same class of retrieval (`get_rel_map(depth)`, `llm_synonym.py:97-104`) works **without cypher at all**. text-to-cypher (`text_to_cypher.py:39-42`) adds an LLM call *and* an injection surface for a capability (arbitrary multi-hop patterns) theo-rag's query class doesn't yet need — a Rule 8 / Rule 11 (YAGNI) argument to defer AGE.

## Cross-cutting Comparison

| Dimension | graphrag (MS) | lightrag | cocoindex | llama-index PropertyGraph |
|---|---|---|---|---|
| Storage backend | parquet tables + lancedb vectors (`graphrag-vectors/pyproject.toml:38`) | Postgres: pgvector tables (`postgres_impl.py:8019-8046`) + Apache AGE graph (`postgres_impl.py:6021`) | declarative → any connector (example: Neo4j, `main.py:44`) | pluggable `PropertyGraphStore` (`base.py:22-50`) |
| Neo4j required? | **No** (in-process graspologic/networkx, `pyproject.toml:46,48`) | **No** — uses Apache AGE, not Neo4j (`Dockerfile.postgres:13`) | Example uses Neo4j but substrate is backend-agnostic (`main.py:7`) | No (store-agnostic; cypher optional, `text_to_cypher.py:80`) |
| Indexing cost | High — per-chunk extract + per-community reports; "~75%" extraction (`methods.md:44`); FastGraphRAG NLP path cheaper (`methods.md:20-33`) | High — per-chunk extract + conditional entity/edge summary (`operate.py:2184`) | Per-file LLM extract, **memoized** so only changed files re-run (`main.py:179`) | Index-time cost is upstream; retrievers are query-time |
| Incremental? | `graphrag update` command (`pyproject.toml:98`) | Merge-by-name upsert (`operate.py:2008-2057`) | **Yes, first-class** — declarative reconciliation + memo + stable-hash id (`main.py:179,253`) | N/A (retrieval-time) |
| Query modes | local / global / drift / basic search | local / global / hybrid / mix / naive (`operate.py:4367-4442`) | N/A (index builder) | text-to-cypher / cypher-template / synonym-expand / vector (`sub_retrievers/*.py`) |
| License | MIT (`graphrag/packages/graphrag/pyproject.toml:24`) | MIT (`lightrag/pyproject.toml:13`) | Apache-2.0 (`cocoindex/pyproject.toml:22`) | MIT (`llama-index-core/pyproject.toml:42`) |
| Language | Python | Python | Rust core + Python | Python |

All four licenses are permissive (MIT / Apache-2.0) — safe to study and borrow patterns.

## ADRs

### D1 — Recommended pgvector-native shape for theo-rag

**Decision.** Two plain Postgres tables behind the existing `Retriever` port, **no Apache AGE, no Neo4j** — traversal by recursive CTE.

```sql
-- Entities: one row per distinct entity, workspace-scoped, pgvector-embedded
CREATE TABLE graph_entities (
  id             TEXT NOT NULL,            -- stable hash of normalized name (cocoindex model)
  workspace_id   TEXT NOT NULL,            -- tenancy isolation (theo-data invariant #2)
  name           TEXT NOT NULL,
  type           TEXT NOT NULL,
  description    TEXT,
  embedding      VECTOR(1536),             -- pgvector cosine, HNSW index
  source_chunk_ids TEXT[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (workspace_id, id)
);
-- Edges: one row per (workspace, src, dst, type); no FK — keyed by entity id
CREATE TABLE graph_edges (
  workspace_id   TEXT NOT NULL,
  src            TEXT NOT NULL,            -- graph_entities.id
  dst            TEXT NOT NULL,            -- graph_entities.id
  type           TEXT NOT NULL,
  weight         REAL NOT NULL DEFAULT 1.0,
  description    TEXT,
  embedding      VECTOR(1536),            -- optional, for global/relation-vector mode
  source_chunk_ids TEXT[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (workspace_id, src, dst, type)
);
CREATE INDEX ON graph_entities USING hnsw (embedding vector_cosine_ops);
CREATE INDEX ON graph_edges (workspace_id, src);
CREATE INDEX ON graph_edges (workspace_id, dst);
```

Retrieval mirrors lightrag local mode: pgvector cosine on `graph_entities.embedding` (seeds), then a recursive CTE `WITH RECURSIVE walk AS (... UNION SELECT ... FROM graph_edges JOIN walk ... WHERE depth < :max_hops)` for the bounded expansion — the SQL equivalent of `_find_most_related_edges_from_entities` (`lightrag/lightrag/operate.py:5197`).

**Anchor.** LightRAG's `LIGHTRAG_VDB_ENTITY` / `LIGHTRAG_VDB_RELATION` (`lightrag/lightrag/kg/postgres_impl.py:8019-8046`) — composite PK `(workspace, id)`, `content_vector VECTOR(dimension)`, `chunk_ids VARCHAR[]` — is a direct one-to-one map to the tables above (theo-rag renames `chunk_ids`→`source_chunk_ids`, `workspace`→`workspace_id`).

**Rationale.** (a) plain tables + recursive CTE avoid an entire extension (AGE) for a 1-2 hop expansion theo-rag's query class needs (`lightrag/lightrag/operate.py:5197`, `llama-index/.../sub_retrievers/llm_synonym.py:97-104` prove bounded traversal without cypher); (b) `(workspace_id, ...)` PK enforces the theo-data tenancy invariant in the schema; (c) idempotent `ON CONFLICT (workspace_id, src, dst, type) DO UPDATE` reuses theo-rag's existing upsert discipline (`packages/core/src/domain/pipeline/_internal/insert-chunks-embeddings.ts:80`).

**Rejected alternatives.** (1) **Apache AGE / Neo4j** (`lightrag/lightrag/kg/postgres_impl.py:6021`, `cocoindex/examples/docs_to_knowledge_graph/main.py:68`) — adds a graph engine + cypher injection surface (`llama-index/.../sub_retrievers/text_to_cypher.py:39-42`) for a capability (arbitrary graph patterns) not yet demonstrated to be needed; defer until D3 proves a deep-traversal query class. (2) **Full MS-GraphRAG hierarchical communities** (`graphrag/docs/index/default_dataflow.md:124-168`) — the Leiden + per-community-report machinery (`graphrag/packages/graphrag/pyproject.toml:46`) is heavy and its cost is the per-community LLM summary; defer communities to a v2 slice gated on a proven global-sensemaking win.

### D2 — Deferred-LLM indexing to control cost

**Decision.** Extract entities/edges with a **cheap, LLM-free path at index time** (NLP noun-phrase + co-occurrence), and defer any LLM to query time — borrowing the FastGraphRAG/"LazyGraphRAG" idea, not MS-GraphRAG's per-chunk-plus-per-community LLM.

**Cost evidence (Q1).** MS states graph extraction is **"roughly 75% of indexing cost"** (`graphrag/docs/index/methods.md:44`), and Standard GraphRAG additionally spends per-entity/per-relationship summarization + per-community report LLM calls (`graphrag/docs/index/default_dataflow.md:108-160`). FastGraphRAG replaces extraction with **NLP noun-phrase extraction (NLTK/spaCy) + text-unit co-occurrence** for relationships (`graphrag/docs/index/methods.md:20-33`), and lightrag's own summary step is already **conditional on description-list size** (`lightrag/lightrag/operate.py:2184`), i.e. skipped when unnecessary. Deps for the cheap path already ship in graphrag (`nltk~=3.9`, `spacy~=3.8` — `graphrag/packages/graphrag/pyproject.toml:49,54`).

**Rationale.** A cheap extraction path makes the graph index affordable to build per-tenant continuously (theo-rag's multi-tenant sync); the LLM is spent only at query time on retrieved context, where CRAG/Self-RAG already run. This respects Rule 10 (KISS) and Rule 11 (YAGNI): don't pay O(n_chunks) LLM extraction + O(n_communities) reports before the eval (D3) proves the graph earns it.

**Rejected alternative.** **MS Standard GraphRAG per-chunk extraction + community reports** (`graphrag/docs/index/methods.md:7-14`) — highest fidelity but "~75% of indexing cost" (`methods.md:44`) and produces community summaries whose value is exactly the global-sensemaking query class that arXiv:2506.05690 (plan Context) says GraphRAG often *loses* on outside relational data. Do not pay it before D3.

### D3 — Eval method that must PROVE the gain before build

**Decision (non-negotiable gate).** Before building the traversal engine, build a **stratified eval harness** on theo-rag's own corpus and prove the graph retriever beats the current hybrid+rerank baseline on the query class it claims to win.

**Query set — stratified by class:**
- **local-fact** ("what is X's Y?") — expected: graph ≈ baseline (vanilla hybrid already strong; arXiv:2506.05690 warns graph loses here).
- **global-sensemaking** ("what themes span these sources?") — expected: graph > baseline (the MS global-search claim, `graphrag/docs/index/methods.md:42-44`).
- **multi-hop** ("how does A connect to C via B?") — expected: graph > baseline (bounded-CTE expansion, the `lightrag/lightrag/operate.py:5197` pattern).

**Metric.** Answer-level: retrieval recall@k of gold-supporting chunks + an LLM-judge groundedness/faithfulness score, **A/B'd graph-retriever vs the existing hybrid+rerank retriever** on the identical query set. Report per-stratum, not aggregate — a single global average hides the local-fact regression the literature predicts.

**How the references benchmark (borrowed method).** graphrag pins deterministic golden-file outputs and separates global vs local search (`graphrag/tests/unit/indexing/test_create_communities.py:527-561` golden fixtures; `graphrag/pyproject.toml:100` `query` command with local/global modes); lightrag exposes the modes as first-class so an eval can hold corpus fixed and vary only `mode` (`lightrag/lightrag/operate.py:4367-4442`). theo-rag's harness reuses that shape: fixed corpus, vary retriever, judge per stratum. **This section is the SHIPPABLE gate: GO-STAGED means D3 ships and passes before the D1 traversal engine is built.**

**Rejected alternative.** Build first, measure later — refuted by the plan's cited 2025 finding ("GraphRAG frequently underperforms vanilla RAG outside global/multi-hop", arXiv:2506.05690, plan Context): building an expensive index for an unproven gain is the exact YAGNI/KISS violation this cycle exists to prevent.

### D4 — DIP fit

**Decision.** Ship a `createGraphRetriever(): Retriever` factory that implements the existing `Retriever` port — no pipeline rewrite.

**Fit.** The port is `Retriever { retrieve(params: RetrieveParams): Promise<ScoredChunk[]> }` with factory-function + DI(`pg.Pool`, `Embedder`) construction (`packages/core/src/domain/retrievers/types.ts:24-49`). A graph retriever is *another implementation of the same interface*: it takes the same `RetrieveParams`, does pgvector-seed + recursive-CTE-expand, and returns `ScoredChunk[]` — indistinguishable to callers from `VectorRetriever`/`HybridRetriever` (`types.ts:20-28` explicitly notes future retrievers "return the SAME interface"). Composition happens at the root (DI of `pg.Pool`+`Embedder`), matching `rules/architecture.md:20` ("Adapters implement domain interfaces. The domain defines the contract; the adapter satisfies it") and § 2 DIP. This is the cleanest possible integration: the graph mode is a strategy behind an existing port, selectable by `RetrieveParams.strategy`, gated by D3's proof.

## Recommendations

Per research question, one concrete decision proposal:

- **Q1 (build pipeline):** Adopt the extract→(cheap)→edges→optional-communities ordering from `graphrag/docs/index/default_dataflow.md`, but **stop before hierarchical communities** in v1 — communities are the high-cost, uncertain-value stage. → build entities+edges only first.
- **Q2 (storage):** Adopt LightRAG's **pgvector entity/relation tables verbatim** (`postgres_impl.py:8019-8046`), renamed to theo-rag conventions (D1). Do NOT adopt its AGE graph layer.
- **Q3 (routing):** Implement LightRAG's dual-level local/global as `RetrieveParams` strategies; use a **recursive CTE** for expansion (not cypher/AGE), justified by `operate.py:5197` + `llm_synonym.py:97-104`.
- **Q4 (deps):** Confirmed Neo4j-free build. Use pgvector (already in theo-rag) + a recursive CTE; a cheap NLP extractor (co-occurrence) needs no `graspologic`/`spacy` unless communities ship later.
- **Q5 (incremental):** Reuse theo-rag's sha-dedup as the extraction trigger; upsert entities/edges `ON CONFLICT (workspace_id, ...) DO UPDATE` (cocoindex stable-hash-id model + lightrag merge-by-name) — `insert-chunks-embeddings.ts:80` is the existing pattern.
- **Q6 (index tests):** Unit-test the graph algebra hermetically (no LLM), golden-file style, per `graphrag/tests/unit/indexing/*`.
- **Q7 (PG tests):** Add `graph-store-isolation-pg.integration.test.ts` asserting cross-`workspace_id` isolation + bounded traversal, per `lightrag/tests/kg/test_graph_storage.py:449` and theo-rag's `*-isolation-pg` convention.

**Overall verdict: GO-STAGED.**
1. **Stage 0 (gate):** Build D3's eval harness + a minimal plain-pgvector `graph_entities`/`graph_edges` store with cheap (LLM-free) extraction behind `createGraphRetriever()` (D1, D2, D4). **Prove the per-stratum win before proceeding.**
2. **Stage 1 (conditional on Stage 0 passing on ≥1 stratum):** Optimize the recursive-CTE expansion + relation-vector global mode.
3. **Stage 2 (deferred, conditional on a proven global-sensemaking win):** Hierarchical communities + per-community reports (the expensive MS path) and/or Apache AGE for deep traversal.
NO-GO if D3 shows no per-stratum win over hybrid+rerank — the literature (arXiv:2506.05690) makes that a real outcome to respect, not a formality.

## Blocked questions (if any)

None — all 7 research questions (Q1-Q7) were answered against real source with line-exact citations under `.claude/knowledge-base/references/`.
