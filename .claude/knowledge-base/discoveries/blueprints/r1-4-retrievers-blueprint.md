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

**Pattern: HTTP-client integration against a running R2R server stack — not direct-DB.** r2r's `tests/integration/test_retrieval.py` (892 LoC; 30+ tests) drives a live `R2RClient` against `http://localhost:7272` via session-scoped fixtures. The integration tests verify the FULL stack (HTTP → FastAPI → service layer → Postgres+pgvector) end-to-end, not just the SQL layer.

**Fixture wiring** (`.claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py:9-25`):

```python
@pytest.fixture(scope="session")
def config():
    class TestConfig:
        base_url = "http://localhost:7272"
        superuser_email = "admin@example.com"
        superuser_password = "change_me_immediately"
    return TestConfig()

@pytest.fixture(scope="session")
def client(config):
    """Create a client instance and log in as a superuser."""
    client = R2RClient(config.base_url)
    client.users.login(config.superuser_email, config.superuser_password)
    return client
```

**Test isolation strategy:** session-scoped client + shared DB state across tests. Tests that mutate (e.g., `test_rag_with_filter`) use UUID-suffixed payloads (`suffix = str(uuid.uuid4())`) to avoid cross-test collisions rather than truncating tables between tests (`.../test_retrieval.py:75-82`). No `setup_clean_db`-style fixture. This contrasts sharply with LoopScaleRag's `tests/integration/_helpers/db.ts:setupCleanDb` pattern that truncates per-test.

**Assertion patterns** are weak by design — most assertions check "results is not None" or "len(results) > 0", not score ordering or top-1 correctness:

| Test name (line) | Search mode | Filter shape | Assertion type |
|---|---|---|---|
| `test_search_basic_mode` (28) | `basic` | none | `results is not None` |
| `test_search_advanced_mode_with_filters` (34) | `advanced` | Mongo `{"metadata.document_type": {"$eq": "txt"}}` | `results is not None` |
| `test_search_custom_mode` (47) | `custom` | none + `use_semantic_search=True` | `results is not None` |
| `test_rag_with_filter` (74) | `rag` | Mongo `{"metadata.tier": {"$eq": "test"}}` | `results.completion is not None` |
| `test_error_handling` (209) | `search(query=None)` | n/a | `pytest.raises(R2RException)` with status 400/422 |
| `test_no_results_scenario` (219) | `custom` + nonsense query | none | `len(chunk_search_results) == 0` |
| `test_pagination_limit_one` (233) | `basic` + `limit=1` | none | `len(chunk_search_results) == 1` |
| `test_pagination_offset` (248) | `basic` + `offset=0` vs `offset=1` | none | distinct `chunk_search_results[0].text` across pages |

**Mongo-style filter shape confirmed:** r2r uses the same `{"metadata.field": {"$eq": value}}` MongoDB-operator shape as LoopScaleRag's R0.1 `MetadataFilterSchema` (`.claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py:35`). Direct contract alignment.

**Unit-test layer is mocked** (`.claude/knowledge-base/references/r2r/py/tests/unit/retrieval/conftest.py:1-30`) — uses `unittest.mock.AsyncMock` + `MockSearchSettings` with attribute-defaulting for `use_semantic_search`, `use_hybrid_search`, `limit`, `filters`, `search_strategy`, etc. Unit-test scope is the search-settings + filter-DSL layer (e.g., `test_database_filters.py`); integration scope is the wire format.

**Implication for LoopScaleRag R1.4:** r2r's integration approach (HTTP-driven) is NOT directly transferable to LoopScaleRag's lib-pure model — LoopScaleRag doesn't ship an HTTP layer (it's `looprag-api` in another repo). LoopScaleRag's existing pattern at `tests/integration/retrieval/retrieval.test.ts` (direct `pool.query` + `setupCleanDb` per test) is closer to what a `Retriever` interface integration test needs: assert top-k ordering + score thresholds + filter pre/post semantics against a real pgvector, with deterministic clean-state per test.

### supavec

<!-- DEFER-CORNER-SUB: supavec | Plan Q1 targets r2r only; supavec integration test pattern is observational not load-bearing for R1.4 decisions. Q7 covers supavec under prior_art corner. -->

---

## Coverage Corner 2 — Dependencies

> Populated by Q2.

### r2r

**Driver:** dual-driver setup — `asyncpg >=0.29.0,<0.30.0` (primary async runtime) + `psycopg-binary >=3.2.3,<4.0.0` (sync alembic + utility scripts). Both pinned in `.claude/knowledge-base/references/r2r/py/pyproject.toml:22,41`. Resolved versions confirmed in `.claude/knowledge-base/references/r2r/py/uv.lock:241-256` (asyncpg 0.29.0 + per-platform wheels).

**ORM:** `sqlalchemy >=2.0.30,<3.0.0` (`.claude/knowledge-base/references/r2r/py/pyproject.toml:84`) for table mappings; pgvector operations bypass SQLAlchemy and go direct via asyncpg.

**Migrations:** `alembic >=1.13.3,<2.0.0` (`.claude/knowledge-base/references/r2r/py/pyproject.toml:17`).

**No `pgvector-python` package.** r2r constructs distance-operator SQL directly via an internal `IndexMeasure` enum with `.pgvector_repr` property — e.g., `.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py:432`:

```python
distance_calc = f"{table_name}.vec {search_settings.chunk_settings.index_measure.pgvector_repr} $1::vector{vector_dim}"
```

This means the `pgvector` extension itself is server-side only — no Python wrapper lib at the client. The application owns the SQL composition (`<=>`, `<->`, `<#>`) via enum-to-string mapping.

**pgvector extension version:** the extension is created at runtime (see Q3) via `CREATE EXTENSION IF NOT EXISTS vector;`. The version is determined by whatever pgvector ships on the Postgres image r2r runs against — there's no `pgvector >= X` pin anywhere in `py/pyproject.toml` (which is consistent: it's a Postgres extension, not a Python package).

**Implication for LoopScaleRag R1.4:** LoopScaleRag's `pg ^8.13.0` + Drizzle ORM mirrors r2r's pattern at the contract layer: ORM for schema + table mapping, raw SQL for pgvector operators. Difference: LoopScaleRag's TS `pg` client is synchronous (callback/promise-based); r2r's `asyncpg` is native asyncio. R1.4 `VectorRetriever` can stay on `pg` per CLAUDE.md locked decision; no driver bump needed for R1.4.

### supavec

Cross-referenced from Q7 (see Coverage Corner 5). supavec's `packages/api/package.json` pulls `@langchain/community/vectorstores/supabase` + `@langchain/openai`, which transitively bring `@supabase/supabase-js` (REST/RPC client) — NOT raw `pg`. Different model entirely: supavec issues `match_documents` RPC calls server-side instead of constructing SQL client-side. See Q7 for detail.

---

## Coverage Corner 3 — Tools

> Populated by Q3.

### r2r

**Postgres image:** `pgvector/pgvector:pg16` (the canonical maintainer-built pgvector + Postgres 16 image), declared at `.claude/knowledge-base/references/r2r/docker/compose.yaml:9`. Uses `profiles: [postgres]` so the service only starts when invoked with `--profile postgres` — not every-time-up.

```yaml
# .claude/knowledge-base/references/r2r/docker/compose.yaml:8-22
services:
  postgres:
    image: pgvector/pgvector:pg16
    profiles: [postgres]
    env_file:
      - ./env/postgres.env
    volumes:
      - postgres_data:/var/lib/postgresql/data
    ports:
      - "5432:5432"
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 10s
      timeout: 5s
```

**Extension init lives at the application layer (NOT the image, NOT a migration).** Per EC-1 absorption, the `CREATE EXTENSION vector` statement is issued at runtime inside `PostgresDatabaseProvider.initialize()` immediately after the asyncpg pool connects (`.claude/knowledge-base/references/r2r/py/core/providers/database/postgres.py:212-217`):

```python
# database/postgres.py:209-217
async with self.pool.get_connection() as conn:
    if not self.config.disable_create_extension:
        await conn.execute('CREATE EXTENSION IF NOT EXISTS "uuid-ossp";')
        await conn.execute("CREATE EXTENSION IF NOT EXISTS vector;")
        await conn.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm;")
        await conn.execute("CREATE EXTENSION IF NOT EXISTS fuzzystrmatch;")
```

Properties of this pattern:
- **Idempotent** via `IF NOT EXISTS` — safe to re-run on every app boot.
- **Feature-flagged** via `config.disable_create_extension` — operators in managed Postgres environments (e.g., RDS) where the app role can't `CREATE EXTENSION` can opt out and pre-install extensions out-of-band.
- **Four extensions, not one:** beyond `vector`, r2r also requires `uuid-ossp` (UUID gen), `pg_trgm` (trigram FTS), `fuzzystrmatch` (fuzzy matching). Surfaces a deliberate tying of vector retrieval to keyword fuzzy search — relevant to R2.1 hybrid retrieval, OUT OF SCOPE for R1.4 per ADR D3.

**Multi-tenancy:** r2r also creates a schema-per-project (`.claude/knowledge-base/references/r2r/py/core/providers/database/postgres.py:222-224`): `CREATE SCHEMA IF NOT EXISTS "{project_name}";` — out of scope for R1.4 (LoopScaleRag uses single `public` schema per database; multi-tenancy is platform-layer concern in `looprag-api` repo).

**No pgvector init via Alembic.** Migrations live at `.claude/knowledge-base/references/r2r/py/migrations/alembic.ini` but the extension itself is owned by the app boot path, not version-controlled SQL migrations. The migrations handle table schema only.

**`docs/cookbooks/local.md` is NOT a pgvector setup guide** — it's an Ollama local-LLM-serving cookbook (`.claude/knowledge-base/references/r2r/docs/cookbooks/local.md:1-50`). EC-1 was correct that the plan's original Q3 path-mix would mislead the halt-loop.

**Implication for LoopScaleRag R1.4:** LoopScaleRag's pattern aligns with r2r's. LoopScaleRag's `npm run db:push` script already executes `p.query('CREATE EXTENSION IF NOT EXISTS vector')` via Node before `drizzle-kit push` (`package.json:75`), mirroring r2r's app-level extension ensure. Recommendation:
- Keep app-level idempotent `CREATE EXTENSION` per `db:push` (already done).
- Adopt r2r's feature-flag pattern (`disable_create_extension`) for future managed-Postgres support — DEFERRED to R1.4.x.
- Image: keep `ankane/pgvector:v0.5.1` for now; **future bump to `pgvector/pgvector:pg16`** is a low-risk migration tracked as R1.4 follow-up (the official image is more actively maintained).

### supavec

See Q7 for supavec's local dev setup story (`.claude/knowledge-base/references/supavec/LocalSetup.md`); cross-corner reference avoids duplication.

---

## Coverage Corner 4 — Techniques

> Populated by Q4, Q5, Q6.

### r2r — Pre-filter vs post-filter (Q4)

**Strategy: PRE-FILTER.** r2r composes metadata filters into the WHERE clause inline with the vector ORDER BY in a single SQL statement. The HNSW index + WHERE clause combine in one PostgreSQL pass; pgvector handles candidate selection matching the filter then ordering by distance natively. Evidence at `.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py:441-460`:

```python
# database/chunks.py:441-460 (standard float-vector path)
where_clause = ""
params.append(query_param)

if search_settings.filters:
    where_clause, new_params = apply_filters(
        search_settings.filters,
        params,
        mode="where_clause",   # builds 'WHERE foo = $1 AND bar = $2'
    )
    params = new_params

query = f"""
SELECT {select_clause}
FROM {table_name}
{where_clause}                  -- filter BEFORE order
ORDER BY {distance_calc}        -- vector distance
LIMIT ${len(params) + 1}
OFFSET ${len(params) + 2}
"""
```

The composition function `apply_filters` in `.claude/knowledge-base/references/r2r/py/core/providers/database/filters.py:811` is a 11-function module (`_process_filter_dict`, `_process_field_condition`, `_build_array_literal`, `_build_standard_column_condition`, `_build_collection_ids_condition`, `_build_metadata_condition`, `_build_metadata_operator_condition`) that recursively translates the Mongo-style filter DSL into parameterized SQL `WHERE` fragments.

**Two-stage binary-vector mode** also exists at `.../chunks.py:393-416` for INT1 (binary) vectors: stage 1 selects an `extended_limit` candidate pool via cheap binary distance; stage 2 re-ranks the candidates by exact cosine. The standard FP32 path skips stage 1.

**Filter dialect:** Mongo-style operators `{"metadata.field": {"$eq": val}}` — same shape as LoopScaleRag's R0.1 `MetadataFilterSchema`. The DSL supports `$eq`, `$in`, nested AND/OR (multiple operator branches per `_process_filter_dict`), and metadata-jsonb traversal.

**Score normalization:** `score = 1 - float(result["distance"])` (`.../chunks.py:471`) — converts cosine distance to cosine similarity (0-1). Standard inversion.

**Hybrid keyword path uses the SAME apply_filters call** with `mode="condition_only"` so the same DSL composes WHERE conditions joined with `fts @@ websearch_to_tsquery('english', $1)` (`.../chunks.py:484-499`). Reused infrastructure, different vector predicate — R2.1 will revisit this for hybrid retrieval; OUT OF SCOPE for R1.4 per ADR D3.

**No post-filter fallback.** r2r does NOT implement a "top-k then filter Python-side" path. Pre-filter is the only mode, which is the modern recommendation for pgvector + HNSW: HNSW's approximate nearest-neighbor with a WHERE clause is supported natively as of pgvector 0.5+; older guidance to filter post-hoc was a workaround for the earlier HNSW limitation.

**Implication for LoopScaleRag R1.4:** adopt pre-filter as the single strategy. R0.1's `MetadataFilterSchema` Mongo dialect is directly portable to a TS equivalent of `apply_filters` (the SQL building blocks are ~150 LoC and library-free). Recommend a `VectorRetriever` that composes:

```ts
SELECT ... FROM embeddings e JOIN chunks c ON c.id = e.chunk_id
WHERE {metadata + collection_id + document_status filters}
ORDER BY e.vector <=> $query_vec::vector
LIMIT $top_k OFFSET 0
```

The `<=>` operator is locked by R0.2 HNSW `vector_cosine_ops` index.

### r2r — Distance metric default + API (Q5)

**Default metric: `IndexMeasure.cosine_distance`.** Confirmed in three places:

1. **Code default in the indexing API** (`.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py:777-806`):
   ```python
   index_measure: IndexMeasure = IndexMeasure.cosine_distance,
   # ...
   # index_measure (IndexMeasure, optional): The measure to index for. Defaults to 'cosine_distance'.
   ```

2. **HTTP API contract** (`.claude/knowledge-base/references/r2r/py/core/main/api/v3/indices_router.py:52`):
   ```python
   "index_measure": "cosine_distance",  # Similarity measure
   ```

3. **User-facing docs** (`.../indices_router.py:195`): "cosine_distance: Best for comparing semantic similarity".

**Configurability:** the metric is BOTH index-time (CREATE INDEX) AND query-time (ORDER BY operator) configurable via `search_settings.chunk_settings.index_measure`. r2r picks the operator at runtime via `pgvector_repr` property on the enum (`.claude/knowledge-base/references/r2r/py/shared/abstractions/vector.py:67-76`):

```python
@property
def pgvector_repr(self) -> str:
    return {
        IndexMeasure.l2_distance: "<->",
        IndexMeasure.max_inner_product: "<#>",
        IndexMeasure.cosine_distance: "<=>",
        IndexMeasure.l1_distance: "<+>",
        IndexMeasure.hamming_distance: "<~>",
        IndexMeasure.jaccard_distance: "<%>",
    }[self]
```

And the corresponding pgvector ops class for CREATE INDEX via `.ops` (`.../vector.py:56-65`): `_l2_ops`, `_ip_ops`, `_cosine_ops`, `_l1_ops`, `_hamming_ops`, `_jaccard_ops`.

**Six metrics supported.** This is broader than typical (cosine + L2 + IP). r2r's coverage of L1 + Hamming + Jaccard accommodates binary vectors + sparse-data domains — relevant if LoopScaleRag later supports non-OpenAI embeddings (LSH, etc.). For R1.4 MVP, cosine suffices.

**Per-query override mechanism:** the chunks SQL composition uses `search_settings.chunk_settings.index_measure.pgvector_repr` (`.../chunks.py:432`), so a caller can supply a different `IndexMeasure` per-search and the SQL operator swaps in. The INDEX must be created with matching `_ops`, otherwise the planner can't use HNSW for that query — i.e., the per-query override is only useful when the chosen index actually exists.

**Implication for LoopScaleRag R1.4:**
- **Default: cosine** (already locked at R0.2 schema level — HNSW index uses `vector_cosine_ops`).
- **Public API:** R1.4 ships cosine-only; do NOT expose distance metric configurability in v1 (YAGNI). R0.1's `RetrieveParamsSchema` has no `distance_metric` field today — keep it that way; surface configurability only when a second metric ships (R2.x).
- **Enum pattern:** if future configurability is needed, mirror r2r's `IndexMeasure(str, Enum)` + `pgvector_repr` property + `ops` property. Both `pgvector_repr` and `ops` map are ~6 lines each — clean borrow.
- **Score normalization:** ship `score = 1 - cosine_distance` (R0.1's `ScoredChunkSchema` accepts a `score: number` field).

### r2r — Retriever interface boundary (Q6)

**Pattern: minimal ABC + duck-typed search methods on the concrete subclass.** r2r does NOT have a dedicated `Retriever` ABC. The retrieval boundary is split across three layers:

1. **`Handler(ABC)`** at `.claude/knowledge-base/references/r2r/py/core/base/providers/database.py:57-72` is the only formal abstract base in the database layer. It enforces only lifecycle:
   ```python
   class Handler(ABC):
       def __init__(self, project_name: str, connection_manager: DatabaseConnectionManager):
           self.project_name = project_name
           self.connection_manager = connection_manager

       def _get_table_name(self, base_name: str) -> str:
           return f'"{get_current_project_schema() or self.project_name}"."{base_name}"'

       @abstractmethod
       def create_tables(self): pass
   ```
   The abstract surface is `create_tables` ONLY — there is NO abstract `search`, `retrieve`, or `query` method.

2. **`PostgresChunksHandler(Handler)`** at `.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py:75` is the concrete implementation owning all retrieval public methods AS CONCRETE methods (not implementing an abstract contract):
   - `semantic_search(query_vector, search_settings)` — `.../chunks.py:327`
   - `full_text_search(query_text, search_settings)` — `.../chunks.py:484`
   - `hybrid_search(query_text, query_vector, search_settings)` — `.../chunks.py:538`
   - `search_documents(query_text, settings)` — `.../chunks.py:1149`

3. **`RetrievalService(Service)`** at `.claude/knowledge-base/references/r2r/py/core/main/services/retrieval_service.py:248` is the HTTP-facing orchestrator. It composes `PostgresChunksHandler` + LLM provider + graph search + web search. Public methods:
   - `search(query, search_settings)` — `.../retrieval_service.py:259`
   - `_basic_search`, `_rag_fusion_search`, `_hyde_search` — internal variants
   - `_vector_search_logic` (line 651), `_graph_search_logic` (line 731) — internal worker entry points
   - `rag(...)`, `agent(...)`, `embedding(...)`, `completion(...)` — full RAG surface

**Why no `Retriever` ABC?** Python duck-typing absorbs the contract at runtime — `RetrievalService` can call `chunks_handler.semantic_search(...)` without the type checker forcing a base class declaration. The pattern is "minimal ceremony + concrete cohesion": one Handler base for lifecycle (multi-tenant schema awareness, connection-manager dependency injection), then concrete handlers own their domain.

**`DatabaseConnectionManager(ABC)`** is the lowest abstraction — connection pool lifecycle — with abstract `initialize()` (`.../core/base/providers/database.py:52`). `PostgresConnectionManager` (`.../core/providers/database/base.py:151`) implements it. Handler holds a reference to a `DatabaseConnectionManager`, so swap-out of Postgres for another DB technically possible (though no other implementation exists in r2r).

**Comparison with LoopScaleRag's pipeline pattern:**

| Aspect | r2r (Python) | LoopScaleRag (TypeScript) |
|---|---|---|
| Abstract boundary | `Handler(ABC)` with only `create_tables` abstract | structural `interface` (e.g., `Loader<TIn>`, `Chunker<TIn>`, `Embedder`) |
| Behavior methods | Concrete on subclass (semantic_search, etc.) | On the interface itself (`embed`, `chunk`, `load`) |
| DIP mechanism | Constructor injection of `connection_manager` | Factory function with options + injected dependencies |
| Type enforcement | Duck-typing at runtime | TypeScript narrows at compile + factory return type |
| Service orchestrator | `RetrievalService` composes Handler + LLM + graph | n/a (R1.5 will compose; lib-pure surface) |
| Test isolation | One concrete impl per technology | Stub impl for CI + real impl for prod (Embedder pattern) |

**Implication for LoopScaleRag R1.4:** ship `Retriever` as a TypeScript **interface** (NOT ABC), mirroring `Loader<TIn>` + `Chunker<TIn>` + `Embedder` precedent. Factory pattern:

```ts
// Proposed src/retrievers/types.ts
export interface Retriever {
  retrieve(params: RetrieveParams): Promise<ScoredChunk[]>;
  dispose?(): void;
}

// Proposed src/retrievers/vector-retriever.ts
export interface VectorRetrieverOptions {
  pool: Pool;                  // node-pg connection pool (DI)
  embedder: Embedder;          // R1.3 contract (DI)
  collection?: string;          // optional collection scope
}

export function createVectorRetriever(opts: VectorRetrieverOptions): Retriever {
  // ...
}
```

This pattern:
- Honors Inquebrável Rule 13.5 (DIP) without ceremony — TypeScript narrows at compile time.
- Keeps factory shape consistent with R1.1+R1.2+R1.3.
- Leaves room for R2.1 `createHybridRetriever({pool, embedder, ftsConfig})` returning the SAME `Retriever` interface — substitutable per LSP.
- Avoids r2r's "behavior methods are concrete only" gap that would let polymorphic substitution fail silently at runtime.

---

## Coverage Corner 5 — Prior Art

> Populated by Q7 (supavec TS pattern) + Q8 (Rule 9 web evaluation).

### supavec — TS retrieval pattern (Q7)

**Pattern: hybrid wrapper-plus-raw — `@langchain/community` SupabaseVectorStore for default search; raw `supabase.rpc("match_documents", ...)` when caller needs embeddings in response.** Both paths converge on the SAME Postgres function `match_documents` defined server-side.

Code path A — wrapper (`.claude/knowledge-base/references/supavec/packages/api/src/controllers/search.ts:137-149,192-206`):

```ts
const vectorStore = new SupabaseVectorStore(
  new OpenAIEmbeddings({
    modelName: "text-embedding-3-small",
    model: "text-embedding-3-small",
  }),
  {
    client: supabase,                      // @supabase/supabase-js client
    tableName: "documents",
    queryName: "match_documents",          // server-side Postgres function
    filter: { file_id: { in: file_ids } }, // Mongo-style $in scope
  },
);

const similaritySearchWithScoreResults = await vectorStore
  .similaritySearchWithScore(query, k);
```

Code path B — raw RPC (`.../search.ts:160-191`), used when `include_embeddings=true`:

```ts
const embeddings = new OpenAIEmbeddings({ modelName: "text-embedding-3-small" });
const embeddingArray = await embeddings.embedQuery(query);
const queryEmbedding = `[${embeddingArray.join(",")}]`;  // Postgres vector format

const { data, error } = await supabase.rpc("match_documents", {
  query_embedding: queryEmbedding,
  match_count: k,
  filter: { file_id: { in: file_ids } },
});
```

**Key observations:**

1. **The langchain wrapper is a THIN RPC client.** Its `queryName: "match_documents"` config (`.../search.ts:146`) reveals it just delegates to a server-side Postgres function. The wrapper hides one indirection — but `match_documents` SQL still has to be written by hand server-side.

2. **`match_documents` lives in Supabase migrations** (`.../supabase/migrations/` — confirmed location in supavec CLAUDE.md). Supavec doesn't ship a vendor SQL bundle — the user owns the function. This is by design: pgvector + RPC + RLS for multi-tenancy.

3. **Filter shape is MongoDB-style.** `{ file_id: { in: file_ids } }` uses the `$in` operator without the `$` prefix — Supabase-specific dialect that the RPC then translates. NOT directly compatible with R0.1's strict-mode `MetadataFilterSchema` which uses `$in`.

4. **Embedder is locked to OpenAI 3-small.** Same model LoopScaleRag R1.3 ships as default. No DIP at the embedder level — supavec hardcodes the model both inline (line 140) AND in the embed-query path (line 162). Coupling stronger than r2r's or LoopScaleRag's.

5. **Index type is HNSW** (per supavec CLAUDE.md § Performance Optimizations). Same as LoopScaleRag R0.2 schema.

6. **Score normalization:** `result.similarity.toFixed(3)` (`.../search.ts:189`) — formats to string with 3 decimal places. The RPC returns cosine similarity directly (not distance), so no `1 - dist` inversion needed. Different convention than r2r's "distance then invert".

7. **Multi-tenancy via Supabase RLS** at the table level (per supavec CLAUDE.md). RLS enforces team isolation; `file_ids` is the per-request scope inside the tenant. Out of scope for LoopScaleRag R1.4 (LoopScaleRag is lib-pure — multi-tenancy is `looprag-api` concern).

**Implication for LoopScaleRag R1.4:** the wrapper path saves writing `vectorStore.similaritySearchWithScore` glue but COSTS: (a) writing the `match_documents` SQL function server-side AND (b) introducing `@langchain/community` + `@langchain/openai` + `@supabase/supabase-js` deps (Rule 9 cost is high). LoopScaleRag's existing pattern `pg.query(SQL)` against the `embeddings` table is already simpler. Q8 Rule 9 evaluation will formalize the REJECT verdict.

### Rule 9 — TS pgvector library evaluation (Q8)

<!-- TBD: Q8 — What mature TS libraries exist for pgvector retrieval? -->

#### BASELINE anchor (NOT a candidate; this is what LoopScaleRag already uses)

- `pg ^8.13.0` + custom SQL via `<=>` cosine operator — already shipped in R0.x; R1.4 wraps existing pattern into a `Retriever` interface.

#### Candidates evaluated

| Candidate | Verdict | Rationale | Snapshot |
|---|---|---|---|
| `pgvector` npm package (`pgvector/pgvector-node`) | **ADOPT** | MIT, 438 stars, last update 2026-05-31, integrates with `pg` (13+ drivers; Drizzle is one). Exports `pgvector.toSql([1,2,3])` encoder + distance-function name constants (cosineDistance, l2Distance, etc.). NO Retriever abstraction — pure encoder/helper layer. Replaces LoopScaleRag's existing inline `vectorToSql = (v) => '[' + v.join(',') + ']'` (tests/integration/retrieval/retrieval.test.ts:53) with a maintained equivalent. Adds zero transitive deps to LoopScaleRag's tree (`pg` already present). Honors Inquebrável Rule 9 cleanly. | `discoveries/snapshots/r1-4-retrievers/98b148aa0c15470b.md`, `discoveries/snapshots/r1-4-retrievers/9006fa04960630b0.md` |
| `drizzle-orm` pgvector extension helpers | **PARTIAL ADOPT** (already adopted at schema layer; expand) | Apache-2.0, 34.6k stars, last update 2026-06-03. LoopScaleRag R0.2 schema already uses Drizzle 0.45 with `customType`-wrapped `vector('vector')`. The official `vector_extension/vector.ts` (`drizzle-orm/src/pg-core/columns/vector_extension/vector.ts`) ships a typed `vector({ dimensions: 1536 })` column factory — refine R0.2 schema to use the typed variant in a R1.4.x follow-up for compile-time dim safety. **CRITICAL gap:** Drizzle does NOT ship distance helpers (per `orm.drizzle.team/docs/sql`); recommends raw `sql\`...\`` template for `<=>`, `<->`, `<#>`. R1.4 retrievers will use raw `sql` template + `pgvector.toSql()` for query vector serialization. | `discoveries/snapshots/r1-4-retrievers/bebec19dda3a76e4.md`, `discoveries/snapshots/r1-4-retrievers/0a62f88ba425736d.md` |
| `@langchain/community/vectorstores/supabase` | **REJECT** | MIT, 17.7k stars, last update 2026-06-03 (active). Thin RPC client over server-side Postgres function `match_documents` — adapter-only, requires `@supabase/supabase-js` client (NOT raw `pg`). Verdict drivers: (a) LoopScaleRag uses `pg ^8.13.0` per CLAUDE.md locked stack; switching to `@supabase/supabase-js` is a strategic stack break. (b) The wrapper requires user-authored `match_documents` SQL function server-side anyway — no labor saved. (c) Dep chain `@langchain/community + @langchain/core + @langchain/openai` (transitive ~30+ entries) is gratuitous when the pattern Q4 evidenced (single SQL `SELECT WHERE ... ORDER BY vec <=> $1 LIMIT N`) is ~10 lines of LoopScaleRag-native code. (d) Q7 confirmed supavec ALSO ships a raw-RPC fallback path (controllers/search.ts:170-191) — even an enthusiastic langchain shop needed to bypass the wrapper. | `discoveries/snapshots/r1-4-retrievers/af8f357007455891.md` (cross-ref Q7) |

#### Net Rule 9 verdict for R1.4 to-plan

- **CONFIRM** `pg ^8.13.0` as the driver (BASELINE anchor unchanged).
- **ADOPT** `pgvector` npm package as new dep (`pgvector ^0.2.x` — replaces the inline `vectorToSql` helper; Rule 9 evaluation in R1.4 plan declares zero rejected alternatives with rationale).
- **EXPAND** Drizzle ORM usage to typed `vector({ dimensions: 1536 })` column (already a dep; no new dep introduced). DEFER to R1.4.x because R0.2 schema is already shipped and migration would be cross-cutting.
- **REJECT** `@langchain/community/vectorstores/supabase` — stack-break + redundant + gratuitous dep chain.

---

## Cross-cutting Comparison

| Dimension | r2r (Python) | supavec (TS+Supabase) | LoopScaleRag BASELINE (raw pg) | LoopScaleRag R1.4 PROPOSED |
|---|---|---|---|---|
| Vector driver | `asyncpg ^0.29.0` + `psycopg-binary ^3.2.3` | `@supabase/supabase-js` RPC | `pg ^8.13.0` (R0.x) | `pg ^8.13.0` + new `pgvector ^0.2` |
| ORM | SQLAlchemy 2.0 | none (RPC only) | Drizzle 0.45 | Drizzle 0.45 (typed `vector({dim:1536})` planned for R1.4.x) |
| Distance metric default | `cosine_distance` (configurable enum) | cosine via `match_documents` RPC | cosine `<=>` (R0.2 HNSW `vector_cosine_ops`) | cosine `<=>` (no override surface; YAGNI) |
| Filter strategy | **PRE-FILTER** (WHERE + ORDER BY single SQL) | wrapper hides; raw RPC also pre-filter | n/a (raw SQL today) | **PRE-FILTER** (mirror r2r) |
| Filter dialect | Mongo `{"field":{"$eq":val}}` | Mongo `{file_id:{in:[]}}` (no `$` prefix) | R0.1 `MetadataFilterSchema` (`$eq`/`$in`/depth ≤ 8) | R0.1 schema → SQL composer (`apply_filters`-shape) |
| Retriever interface | concrete `PostgresChunksHandler.semantic_search` (no ABC) | concrete controller fn | n/a | TypeScript `interface Retriever` + factory (mirror Loader/Chunker/Embedder) |
| Two-stage re-rank | yes for binary vec (binary distance → exact re-rank) | no | n/a | no (FP32 only — single SQL) |
| Integration test approach | HTTP client against running R2R stack (session fixture) | n/a (no test dir found in scope) | direct `pool.query` + `setupCleanDb` per test | continue direct-DB pattern (lib-pure model) |
| pgvector image | `pgvector/pgvector:pg16` (official maintainer) | Supabase-hosted | `ankane/pgvector:v0.5.1` (legacy) | DEFERRED bump to `pgvector/pgvector:pg16` (R1.4.x) |
| Extension init location | app boot via `CREATE EXTENSION IF NOT EXISTS` (with feature flag) | Supabase pre-installs | `npm run db:push` runs `CREATE EXTENSION IF NOT EXISTS vector` | already aligned with r2r pattern |
| Vector encoder | inline f-string `$1::vector{dim}` | `[1,2,3]` join-join inline | inline `vectorToSql = v => '[' + v.join(',') + ']'` | adopt `pgvector.toSql(v)` (Rule 9 Q8) |
| Score normalization | `1 - distance` (cosine sim) | `result.similarity` (RPC returns sim directly) | n/a today | `score = 1 - cosine_distance` |
| top_k mechanism | `LIMIT $N OFFSET $M` | `match_count: k` arg | n/a today | `LIMIT $top_k OFFSET 0` (R0.1 RetrieveParamsSchema default 8) |

---

## ADRs (synthesized from blueprint findings)

### ADR-R1.4-D1 — `Retriever` interface shape: TypeScript `interface` + factory function (mirror Loader/Chunker/Embedder)

**Decision:** ship `Retriever` as a TypeScript structural `interface` (NOT ABC; NOT class hierarchy). Single method `retrieve(params: RetrieveParams): Promise<ScoredChunk[]>` + optional `dispose?(): void`. Factory `createVectorRetriever(opts: VectorRetrieverOptions): Retriever` returning the interface.

**Rationale:** consistency with R1.1 `Loader<TIn>`, R1.2 `Chunker<TIn>`, R1.3 `Embedder` precedent. r2r's split (`Handler(ABC)` + concrete `semantic_search` as polymorphic-by-duck-typing) was an artifact of Python's ABC ergonomics; TypeScript narrows at compile time without ceremony. Honors Inquebrável Rule 13.5 (DIP) without boilerplate. See Q6.

**Alternatives:** abstract class (rejected — LoopScaleRag baseline is factories), class hierarchy with subclasses (rejected — adds ceremony without buying anything in TS), one-function-no-interface (rejected — kills LSP substitutability for R2.1 `createHybridRetriever`).

### ADR-R1.4-D2 — Filter strategy: PRE-FILTER via SQL composition (single SQL pass)

**Decision:** compose `WHERE {metadata + collection_id + scope filters}` inline with `ORDER BY embeddings.vector <=> $query_vec::vector LIMIT $top_k` in a single SQL statement. NO post-filter Python-side fallback. The pre-filter pattern uses the HNSW index natively per pgvector 0.5+ behavior.

**Rationale:** r2r evidence (Q4 — `.../chunks.py:441-460`) confirms PRE-FILTER as the single supported strategy. No code path post-filters. Modern pgvector + HNSW supports filtered nearest-neighbor natively. R0.1's `MetadataFilterSchema` Mongo dialect maps directly to SQL composer (mirror r2r's `apply_filters` shape).

**Alternatives:** post-filter top-k then app-side (rejected — degraded recall, double work), CTE-based two-stage candidate+rerank (rejected — only useful for binary vectors per r2r evidence; FP32 stays single-pass; YAGNI).

### ADR-R1.4-D3 — Distance metric default: cosine only, NO public configurability in v1

**Decision:** R1.4 MVP ships cosine `<=>` only. R0.2 HNSW index `vector_cosine_ops` is the locked default. The `RetrieveParamsSchema` does NOT expose a `distance_metric` field. Future R2.x can introduce an `IndexMeasure`-style enum (mirror r2r `vector.py:36-76`) when L2/inner-product is genuinely needed.

**Rationale:** Q5 evidence: r2r exposes 6 metrics via `IndexMeasure` enum + `pgvector_repr` property, but configurability requires a matching index to exist — runtime override without index is non-functional. LoopScaleRag's HNSW is cosine-only; exposing a knob the index can't honor is a footgun. YAGNI per Inquebrável Rule 11.

**Alternatives:** ship configurable from day 1 (rejected — index mismatch footgun), default to L2 (rejected — semantic similarity uses cosine universally; R0.2 already pinned).

### ADR-R1.4-D4 — Driver alignment: keep `pg ^8.13.0`; ADOPT `pgvector ^0.2` for encoding

**Decision:** `pg ^8.13.0` remains the runtime driver (CLAUDE.md locked). NEW dep: `pgvector ^0.2.x` to replace inline `vectorToSql = v => '[' + v.join(',') + ']'` (R0.x `tests/integration/retrieval/retrieval.test.ts:53`) with maintained `pgvector.toSql(v)`. Drizzle ORM stays at 0.45 (no bump). Distance helpers via raw `sql\`...\`` template (Drizzle official recommendation).

**Rationale:** Q8 Rule 9 evaluation — `pgvector-node` (MIT, 438 stars, MIT, active 2026-05-31) integrates cleanly with `pg`, zero new transitive deps. Replaces an inline helper that has no test coverage with a battle-tested encoder. r2r evidence (Q2) confirms enum-based operator dispatch is the canonical pattern; `pgvector.toSql` is the TS analog of r2r's `IndexMeasure.pgvector_repr`. Drizzle's stance (per `orm.drizzle.team/docs/sql`) is "raw `sql` template for extensions" — Drizzle's own pgvector column type is a schema-only declaration. Honors Inquebrável Rule 9 cleanly.

**Alternatives:** `@langchain/community/vectorstores/supabase` REJECT (Q8 — stack break + redundant + ~30 transitive deps); keep inline `vectorToSql` (rejected — maintenance burden + drift risk; `pgvector.toSql` is a single function replacement); switch to Postgres.js / Kysely (rejected — `pg` is CLAUDE.md locked).

### ADR-R1.4-D5 — Test discipline: direct-DB `pool.query` + per-test `setupCleanDb` (lib-pure model)

**Decision:** R1.4 integration tests continue LoopScaleRag's existing R0.3 pattern — `tests/integration/retrievers/vector-retriever.test.ts` uses `getPool()` + `setupCleanDb({beforeEach, afterAll})` to drive a real pgvector container (`ankane/pgvector:v0.5.1` per R0.x). Assert top-1 correctness + score thresholds + filter pre/post semantics. NOT r2r's HTTP-client session-shared pattern.

**Rationale:** r2r's pattern (Q1 — `test_retrieval.py` against running R2R server) only applies to systems that ship an HTTP layer. LoopScaleRag is lib-pure (no HTTP layer in this repo). The direct-DB pattern is appropriate for a library asserting SQL correctness. Per-test `setupCleanDb` is more disciplined than r2r's UUID-suffix-to-avoid-collision approach (which only works because r2r relies on document-create idempotence; LoopScaleRag's `embeddings` table has hard uniqueness constraints that would fail).

**Alternatives:** mock-only unit tests (rejected — pgvector SQL behavior is the whole point; mocking defeats the test), shared-state session fixture mirror of r2r (rejected — LoopScaleRag's R0.2 schema rejects duplicate `(chunk_id, provider, model)` and would break r2r-style shared state).

---

## Recommendations

Each recommendation cites the question(s) that motivated it; each maps to an ADR proposed above.

1. **(Q6 → ADR-D1)** Ship `Retriever` as TS structural `interface` with `retrieve(params): Promise<ScoredChunk[]>` + optional `dispose`. Factory `createVectorRetriever({pool, embedder, collection?})` returns `Retriever`. Mirror `Loader<TIn>` / `Chunker<TIn>` / `Embedder` precedent.

2. **(Q4 → ADR-D2)** Adopt PRE-FILTER as the single strategy. Compose `WHERE` from R0.1 `MetadataFilterSchema` via a TS analog of r2r's `apply_filters` (estimated ~150 LoC + dedicated unit tests). Single SQL pass: `WHERE {filter} ORDER BY vector <=> $1 LIMIT $top_k`.

3. **(Q5 → ADR-D3)** Ship cosine `<=>` ONLY in R1.4 MVP. Do NOT expose `distance_metric` in `RetrieveParamsSchema` v1. Score normalization: `score = 1 - cosine_distance`.

4. **(Q2 + Q8 → ADR-D4)** Keep `pg ^8.13.0`. ADD `pgvector ^0.2.x` dep — replaces inline `vectorToSql` helper at `tests/integration/retrieval/retrieval.test.ts:53`. Use `pgvector.toSql(embeddingVector)` for query vector serialization.

5. **(Q8 partial)** EXPAND Drizzle ORM `vector_extension/vector.ts` typed column (`vector({ dimensions: 1536 })`) — DEFER to R1.4.x because R0.2 schema is already shipped; migration is cross-cutting.

6. **(Q1 → ADR-D5)** Integration tests use `tests/integration/retrievers/vector-retriever.test.ts` pattern: `getPool()` + `setupCleanDb({beforeEach, afterAll})` against `ankane/pgvector:v0.5.1` (R0.3 helpers). Assertions: top-1 fact-recall + score threshold ≥ 0.7 (per CLAUDE.md R1.4 gate) + filter pre-filter semantics + empty-result behavior + cross-collection isolation.

7. **(Q3 honesty note)** LoopScaleRag's `npm run db:push` already mirrors r2r's app-level `CREATE EXTENSION IF NOT EXISTS vector`. DEFER bump to `pgvector/pgvector:pg16` (the official maintainer image) to R1.4.x — low-risk migration that needs its own gate.

8. **(Q1 + Q4 honesty note)** Inherit r2r's `apply_filters` Mongo dialect strict semantics — `$eq` / `$in` / nested AND/OR / metadata-jsonb traversal (`.claude/knowledge-base/references/r2r/py/core/providers/database/filters.py:811`). R0.1 `MetadataFilterSchema` already matches the contract; the composer just emits SQL fragments.

9. **(Q7 → ADR-D4)** REJECT `@langchain/community/vectorstores/supabase`. Q7 evidence (supavec controllers/search.ts) shows even langchain-shop projects bypass the wrapper for non-trivial cases. Q8 verdict locks the rejection.

10. **(Cross-cutting)** Subpath export `looprag/retrievers` (mirror R1.1/R1.2/R1.3 precedent). Exports: `Retriever` interface, `VectorRetrieverOptions` type, `createVectorRetriever` factory, `RetrieverError` class.

11. **(Cross-cutting — Goal SMART for R1.4 to-plan)** Dogfood gate per CLAUDE.md: "dado fact conhecido em chunk X, `retrieve(query)` retorna X no top-1 com `score >= 0.7`". Concrete: 10-fact corpus + 10 queries each pointing to one fact's chunk; assert `retrieved[0].chunk_id === expected_id AND retrieved[0].score >= 0.7` per query; aggregate metric `retrieval_top1_recall_above_threshold == 1` (target == 1).

12. **(Cross-cutting — DEFER per ADR D3)** Hybrid retrieval (keyword + vector + RRF) is R2.1's concern; R1.4 strategy enum `vector` only. R0.1 already accepts `strategy: 'keyword' | 'hybrid'` schema-side; R1.4 returns `RetrieverError` when caller requests non-vector.

13. **(Cross-cutting — DEFER)** Reranking (R2.2) and recency_bias + max_chunks_per_document features (R0.1 schema) — DEFER. R1.4 implements baseline `retrieve` only. Surface in R1.4 plan `## Out of Scope`.

14. **(Cross-cutting — naming)** `score` field on `ScoredChunkSchema` (R0.1) is the canonical similarity number (0-1 range, cosine). DO NOT rename to `similarity` or `relevance` — R0.1 contract is shipped and Stripe-style stable.

---

## Blocked questions (if any)

> Honest record of any question that could not be answered within the budget.

<!-- TBD: populated only if some Q ends with status `blocked` -->

---

## Compaction Boundary (OPTIONAL — only if context will be compacted before /to-plan)

> Per `discover-blueprint-golden-rule.md § Compaction Boundary — OPTIONAL`.

<!-- TBD: optional; declare only if compaction needed -->
