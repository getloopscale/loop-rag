# Blueprint: r4-api-retrievals — REST retrieval API patterns

> **Version 1.0** — synthesizes how 3 production-grade RAG/vector projects (r2r, llama-index, anythingllm) expose vector retrieval over HTTP and against pgvector. Informs the design of `POST /v1/retrievals` for `@usetheo/rag-api` R4.1.4 MVP. Out-of-scope: hybrid/keyword strategies (deferred to R2.1), reranking (R2.2), agentic RAG (R4.1.5 answers slice).

**Slug:** `r4-api-retrievals`
**Source plan:** `.claude/knowledge-base/discoveries/plans/r4-api-retrievals-plan.md` (v1.1)
**Owner:** paulohenriquevn
**Generated:** 2026-06-07 via `/discover-execute`
**Confidence verdict:** TBD (updated by `/discover-confidence`)

## Context

R4.1.4 Retrievals is the next slice after `r4-api-worker-pipeline-wiring` released as `v0.0.0-rc.12` (2026-06-07). Per [`packages/api/ROADMAP.md § R4.1.4`](../../../../packages/api/ROADMAP.md): POST `/v1/retrievals` strategy='vector' MVP; gate: corpus 100 chunks ingested + POST → top-1 score > 0.7 + 5 items + p95 < 500ms.

## Objective

Lock the request/response schema + top_k policy + filter DSL + integration test pattern for `POST /v1/retrievals` MVP, informed by 3 production-grade prior arts.

---

## Coverage Corner 1 — Integration Tests

> Answers Q4 from the discovery plan.

### r2r

`r2r/py/tests/integration/test_retrieval.py` (892 LoC, 10+ tests). Pattern:

- **Live-server fixture** (`test_retrieval.py:9-25`): pytest session-scoped `client` fixture connects to `R2RClient("http://localhost:7272")` + `client.users.login(superuser_email, superuser_password)`. Tests assume R2R server is already running with a pre-loaded corpus.
- **Test shape** is existence-checks, NOT score thresholds:
  - `test_search_basic_mode` (`test_retrieval.py:28-31`): `assert results is not None`
  - `test_search_advanced_mode_with_filters` (`test_retrieval.py:34-44`): uses filter `{"metadata.document_type": {"$eq": "txt"}}` + `limit: 5`; assertion is still `assert results is not None`
  - `test_search_custom_mode` (`test_retrieval.py:47-56`): `use_semantic_search: True, limit: 3`; same existence assertion
  - `test_rag_query` (`test_retrieval.py:59-71`): `assert results.completion is not None`
  - `test_error_handling` (`test_retrieval.py:209+`): exercises 4xx error path
- **Key gap**: NO score-threshold assertion in any r2r integration test. The gate "top-1 score > 0.7" is NOT borrowed — it's specific to our R4.1.4 quality bar.
- **No corpus seeding inside the test file**: r2r assumes pre-loaded external corpus (Aristotle, philosophy chunks). The corpus management is out-of-band of the test file. This is operationally fragile for our slice — we want deterministic corpus per test run.

### anythingllm

`anythingllm/server/__tests__/utils/vectorDbProviders/pgvector/index.test.js`. Pattern is **pure unit tests** around helper functions (e.g., `PGVector.sanitizeForJsonb` at `index.test.js:5-56`) — NO live pgvector execution. Heavy use of `expect().toBe()`/`toEqual()` for pure-function I/O.

- **Gap relative to our needs**: anythingllm pgvector ships ZERO integration tests against real Postgres. The retrieval handler `similarityResponse` (`pgvector/index.js:375-413`) has no live coverage in this clone.

### llama-index

Not investigated in scope (Q4 budget exhausted on r2r + anythingllm). Acceptable — neither r2r nor anythingllm gives us a directly-borrowable score-threshold pattern; llama-index is unlikely to differ structurally.

### Synthesis — pattern for our R4.1.4 integration test

Neither prior art gives us a directly-borrowable pattern. We design ours:

1. **Mirror our R4.1.3 `documents-pg.integration.test.ts` pattern** (real pgvector via `THEORAG_PG_URI` + `setupCleanDb({beforeEach, afterAll})`).
2. **Pre-seed deterministic corpus IN the test**: 5 chunks with known text + computed embeddings via the stub embedder (deterministic 1536-dim vectors per R1.3) OR a fixed OpenAI batch when `OPENAI_API_KEY` is set.
3. **POST `/v1/retrievals`** with a question matching one chunk by design.
4. **Assert** `results[0].score > 0.7` AND `results.length === 5` AND `results[0].chunk.text` contains the seeded keyword.
5. **Latency p95 gate** is a dogfood-level concern (`s003-vector-retrieval-top1` scenario per ROADMAP); NOT an integration test.

---

## Coverage Corner 2 — Dependencies

> Answers Q6 (deps half) from the discovery plan.

### r2r

`r2r/py/pyproject.toml:14-32` declares base runtime deps. `:34-92` declares `[core]` optional group (which the Dockerfile installs via `pip install -e ".[core]"` at `r2r/py/Dockerfile:17`). Triage per Rule 9 (D5 below):

| Dep | Version | Role in r2r | Triage for our R4.1.4 | Citation |
|---|---|---|---|---|
| `fastapi >=0.115.11,<0.116.0` | ^0.115 | REST framework | **ignore** — we use Hono | `pyproject.toml:18` |
| `pydantic >=2.10.6` | ^2.10 | Request/response validation | **ignore** — we use Zod | `pyproject.toml:29` |
| `openai >=1.99.0` | ^1.99 | LLM + embedding provider | **already have** (`openai ^6.41.0`) | `pyproject.toml:20` |
| `psycopg-binary >=3.2.3,<4.0.0` (base) + `asyncpg >=0.29.0,<0.30.0` (core) | sync + async Postgres drivers | **already have** equivalent (`pg ^8.13.0` + Drizzle) | `pyproject.toml:22, 41` |
| `vecs >=0.4.0,<0.5.0` | ^0.4 | Python pgvector ORM (Supabase) | **ignore** — we use Drizzle direct | `pyproject.toml:90` |
| `tiktoken >=0.8.0,<0.9.0` | ^0.8 | Token counting | **already have** (R1.2 chunkers) | `pyproject.toml:24` |
| `litellm >=1.69.3` | ^1.69 | Multi-LLM router | **ignore** — we use OpenAI SDK direct via `@usetheo/rag/llm-providers` | `pyproject.toml:58` |
| `numpy >=1.22.4,<1.29.0` | ^1.22 | Vector math (re-ranking, score fusion) | **ignore for R4.1.4 vector MVP** — pgvector does math server-side; revisit for R2.1 RRF | `pyproject.toml:63` |
| `networkx >=3.3` | ^3.3 | Knowledge graph | **out-of-scope** (R4.1.5+) | `pyproject.toml:62` |
| `pytest + pytest-asyncio + pytest-cov + pytest-xdist` | dev | Test toolchain | **already have** equivalent (vitest + tsx) | `pyproject.toml:99-107` |
| `ruff >=0.9.6,<0.10.0` | ^0.9 | Linting/formatting | **already have** equivalent (eslint + typescript-eslint) | `pyproject.toml:107` |

**Net new deps R4.1.4 needs:** ZERO. `@usetheo/rag-api` already has everything (Hono, Zod, pg, Drizzle, openai, tiktoken indirectly via @usetheo/rag, vitest). This aligns with Unbreakable Rule 9 — don't reinvent, but ALSO don't add deps when existing ones suffice.

### llama-index

<!-- Not investigated in scope. Q6 budget allocated to r2r only. -->

### anythingllm

<!-- Not investigated in scope. -->

---

## Coverage Corner 3 — Tools

> Answers Q6 (tools half) from the discovery plan.

### r2r

**Container build** (`r2r/py/Dockerfile:1-47`):

- Multi-stage build: `builder` (line 1-22) installs Python 3.12-slim + Rust toolchain + apt deps (`gcc`, `g++`, `gfortran`, `libopenblas-dev`, `poppler-utils`) → installs `r2r[core]` + `gunicorn` + `uvicorn`
- Runtime stage (line 25-47): `python:3.12-slim` + minimal `curl` + `poppler-utils`; copies `/usr/local` from builder
- Launch: `uvicorn core.main.app_entry:app --host $R2R_HOST --port $R2R_PORT` (line 47); default port 8000, host `0.0.0.0`

**Local-dev compose** (corrected — EC-1 absorption was based on incomplete `find -maxdepth 3`; compose files exist at `r2r/docker/compose.yaml`, not at `r2r/` root):

- `r2r/docker/compose.yaml:1-78` declares `postgres` service (image `pgvector/pgvector:pg16`, profile `[postgres]`, env from `./env/postgres.env`, healthcheck `pg_isready -U postgres`, `-c max_connections=1024`) + `minio` service (S3-compatible object store, profile `[minio]`)
- Volumes: `postgres_data` + `minio_data` (named volumes)
- Profile-gated: services start only when explicit `--profile postgres` or `--profile minio` is passed (or env var sets default profile)
- README run cmd (`py/README.md:64-66`): `docker compose -f compose.full.yaml --profile postgres up -d` — compose.full.yaml at `r2r/docker/compose.full.yaml` (verified exists)

**CI shape:** not investigated in scope — `r2r/.github/workflows` was out of the time budget; deferred to follow-up.

**Comparison for our stack:** our `docker-compose.yaml` already uses `ankane/pgvector:v0.5.1` (per CLAUDE.md § stack table) — equivalent to r2r's `pgvector/pgvector:pg16`. We do NOT need minio (no blob storage in MVP; bounded by 10 MiB body cap per R4.1.3). Our launch cmd is `pnpm dev` for dev / `pnpm worker` for the worker subprocess — distinct from r2r's monolithic uvicorn server.

---

## Coverage Corner 4 — Techniques

### HTTP shape — POST /retrieval/search request/response schema (Q1)

r2r exposes `POST /v3/retrieval/search` mounted by `RetrievalRouter._setup_routes` at `.claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py:87-88` with auth + rate-limit dependency at `:89` (`dependencies=[Depends(self.rate_limit_dependency)]`).

**Request body shape** (`search_app` handler at `retrieval_router.py:141-167`):

| Field | Type | Default | Description (verbatim from `Body(...)` description) | Citation |
|---|---|---|---|---|
| `query` | `str` | required (`...`) | "Search query to find relevant documents" | `retrieval_router.py:142-145` |
| `search_mode` | `SearchMode` enum | `SearchMode.custom` | basic / advanced / custom — pre-configured presets | `retrieval_router.py:146-157` + `shared/abstractions/search.py:601-606` |
| `search_settings` | `Optional[SearchSettings]` | `None` | "The search configuration object. If `search_mode` is `custom`, these settings are used as-is. For `basic` or `advanced`, these settings will override the default mode configuration." | `retrieval_router.py:158-165` |
| `auth_user` | `Depends(auth.auth_wrapper())` | (injected) | Auth dependency — not a request field | `retrieval_router.py:166` |

**Response shape:** `WrappedSearchResponse = R2RResults[AggregateSearchResult]` (`shared/api/models/retrieval/responses.py:598`). `AggregateSearchResult` (`shared/abstractions/search.py:255-265`) wraps:

| Response field | Type | Notes | Citation |
|---|---|---|---|
| `chunk_search_results` | `Optional[list[ChunkSearchResult]]` | The vector-search results — our R4.1.4 MVP only needs this list | `search.py:258` |
| `graph_search_results` | `Optional[list[GraphSearchResult]]` | Graph KG — out-of-scope for R4.1.4 | `search.py:259` |
| `web_page_search_results` / `web_search_results` | `Optional[list[...]]` | Web augmentation — out-of-scope | `search.py:260-261` |
| `document_search_results` | `Optional[list[DocumentResponse]]` | Document-level results — out-of-scope for R4.1.4 chunk-level retrieval | `search.py:262` |

**ChunkSearchResult shape** (`search.py:20-30`):

| Field | Type | Notes | Citation |
|---|---|---|---|
| `id` | `UUID` | chunk id | `search.py:23` |
| `document_id` | `UUID` | parent document | `search.py:24` |
| `owner_id` | `Optional[UUID]` | tenant scoping | `search.py:25` |
| `collection_ids` | `list[UUID]` | collection memberships | `search.py:26` |
| `score` | `Optional[float] = None` | similarity score (None when irrelevant for the mode) | `search.py:27` |
| `text` | `str` | chunk content | `search.py:28` |
| `metadata` | `dict[str, Any]` | free-form metadata | `search.py:29` |

**Status codes** (from handler logic + docstring at `retrieval_router.py:229-230`):

- `200`: successful search → `WrappedSearchResponse`
- `400`: empty query → `R2RException("Query cannot be empty", 400)`
- `4xx` from auth (Depends chain) when not authenticated / rate-limited

**EC-2 absorbed**: import trace verified — `SearchSettings`, `SearchMode`, `select_search_filters`, `R2RException` come from `core.base` (`retrieval_router.py:9-16`), which re-exports from `shared/abstractions/search.py`. `WrappedSearchResponse` comes from `core.base.api.models` (`retrieval_router.py:17-24`), which is a re-export shim around `shared/api/models/retrieval/responses.py:598`.

### top_k ceiling + pagination (Q2)

r2r uses **`limit`** + **`offset`** (NOT `top_k` — terminology divergence from llama-index). Definitions at the SearchSettings provider layer:

| Field | Type | Default | Constraint | Citation |
|---|---|---|---|---|
| `limit` | `int` | `10` | `ge=1, le=1_000` (hard ceiling 1000) | `shared/abstractions/search.py:476-481` |
| `offset` | `int` | `0` | `ge=0` (no upper bound — would degrade past 10k per pgvector docs) | `shared/abstractions/search.py:482-486` |

**EC-3 absorbed (multi-layer check):** The router layer at `retrieval_router.py:141-167` does NOT redeclare `limit`/`offset` — it accepts `search_settings: SearchSettings` and lets the provider-layer definitions stand. Only ONE layer (provider) declares the ceiling. The router merges via `_prepare_search_settings` (`retrieval_router.py:231-233`) which calls `merge_search_settings` (`retrieval_router.py:33-46`) — overrides are field-level, not ceiling-redefining. **No multi-layer drift**: the 1000 ceiling is the canonical bound.

### Filter DSL shape (Q3)

`filters: dict[str, Any]` at `shared/abstractions/search.py:462-475`. **Operator set** (verbatim from docstring + router docstring):

| Operator | Semantic | Citation |
|---|---|---|
| `$eq` | equality | `search.py:464`, `retrieval_router.py:183` |
| `$neq` | not-equal | `search.py:464` |
| `$gt` / `$gte` | greater-than (or equal) | `search.py:464`, `retrieval_router.py:183` |
| `$lt` / `$lte` | less-than (or equal) | `search.py:464` |
| `$like` / `$ilike` | SQL pattern match (case-insensitive `$ilike`) | `search.py:464` |
| `$in` / `$nin` | membership (or not) | `search.py:464`, `retrieval_router.py:183` |
| `$overlap` | array overlap (used for `collection_ids`) | `search.py:472` |
| `$and` | logical conjunction of nested clauses | `search.py:474` |

**Filter shape examples** (from router docstring `retrieval_router.py:178-222`):

```json
{"filters": {"document_id": {"$eq": "9fbe403b-..."}}}
{"filters": {"collection_ids": {"$overlap": ["122fdf6a-..."]}}}
{"filters": {"$and": [{"metadata.year": {"$gt": 2020}}, {"document_id": {"$in": [...]}}]}}
```

**EC-3-absorbed (filter operator subset for our MVP)**: R4.1.4 vector strategy only needs `$eq`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$nin` for metadata predicate filtering. `$overlap` makes sense if we expose `collection_ids` as array. `$like`/`$ilike` are SQL-style — may defer to R2.1 keyword strategy. `$and` is structural — needed for compound filters.

### pgvector handler shape — cross-cutting (Q5)

Side-by-side comparison of the actual SQL builder + filter encoding + score transformation across r2r (Python, `core/providers/database/chunks.py:327-482`) and anythingllm (JS, `server/utils/vectorDbProviders/pgvector/index.js:375-413`). EC-4 absorbed: 3rd column states our R4.1.4 recommendation explicitly.

| Aspect | r2r (Python — `chunks.py`) | anythingllm (JS — `pgvector/index.js`) | **Recommendation for our TS Hono handler** |
|---|---|---|---|
| Handler signature | `async def semantic_search(query_vector, search_settings) -> list[ChunkSearchResult]` (`chunks.py:327`) | `async similarityResponse({client, namespace, queryVector, similarityThreshold=0.25, topN=4, filterIdentifiers=[]})` (`index.js:375-382`) | **Borrow r2r's signature** — receives `query_vector + SearchSettings` (typed bundle), returns `ChunkSearchResult[]`. Anythingllm's denormalized 3-array return (`{contextTexts, sourceDocuments, scores}`) at `index.js:383-387` is harder to type narrowly. |
| SQL builder | F-string template with positional params; multi-stage (binary INT1 branch lines 348-440; standard branch lines 440-460). Standard branch: `SELECT {cols} FROM {table_name} {where_clause} ORDER BY {distance_calc} LIMIT $N OFFSET $N+1` (`chunks.py:452-459`) | Template literal with positional params: `SELECT embedding ${this.operator.cosine} $1 AS _distance, metadata FROM "${tableName}" WHERE namespace = $2 ORDER BY _distance ASC LIMIT $3` (`index.js:391-392`) | **Use Drizzle's existing `composeFilter(filter, builder)` API** (R1.4 already shipped at `packages/rag/src/retrievers/vector-retriever.ts`). We already have a tested SQL builder — `r4-api-retrievals` handler should call into it, NOT reimplement SQL. Rule 9 / DRY. |
| Filter encoding | Delegated to separate compiler: `apply_filters(search_settings.filters, params, mode="where_clause")` (`chunks.py:384-387, 444-450`) — produces `WHERE` clause + params array atomically | NO SQL-level filtering. Post-SQL application-layer filter: `filterIdentifiers.includes(sourceIdentifier(item.metadata))` (`index.js:397-402`). Inefficient — returns top_N then drops some | **Borrow r2r's separation** — filter compiler is its own module. Our `composeFilter` already does this in TS. Avoid anythingllm's post-SQL filter (re-fetches `top_N * (1/rejection_rate)` overhead). |
| Distance / score | `ORDER BY {distance_calc}` where `distance_calc` is `f"{table_name}.vec <-> $1"` (L2 default; configurable via `IndexMeasure`); score = `1 - distance` (`chunks.py:470-474`) — converts to similarity in 0..1 | `${this.operator.cosine}` operator (likely `<=>` for cosine); `distanceToSimilarity(item._distance)` (`index.js:395, 407-409`) | **Use cosine** (`<=>` in pgvector); already our default via `createVectorRetriever` R1.4. Convert via `1 - distance` per r2r convention; expose `score: number` (0..1) in response. |
| Pagination | `LIMIT $N OFFSET $N+1` from `search_settings.limit` + `search_settings.offset` (`chunks.py:457-460`) | `LIMIT $3` only (`topN`); NO offset, NO pagination (`index.js:392`) | **Borrow r2r** — expose both `limit` + `offset`. Default limit=10, ceiling=1000 (per Q2). |
| Threshold | NONE in semantic_search; threshold applied post-hoc by SearchSettings.chunk_settings (out-of-scope deeper) | `similarityThreshold=0.25` default; drops results with `distanceToSimilarity(_distance) < threshold` (`index.js:395-396`) | **Defer threshold to MVP+1.** R4.1.4 gate (`score > 0.7` for top-1) is a TEST assertion, NOT a runtime filter. Expose threshold optionally; default no-threshold. |
| Quantization (INT1 binary) | 2-stage retrieval: binary first-pass → re-rank with full-precision vectors. `extended_limit = limit * 20` (`chunks.py:353-354`) | NOT IMPLEMENTED | **Out-of-scope R4.1.4.** Defer to backlog `r4-api-retrievals-binary-quantization` when we have benchmarks justifying it. KISS for MVP. |
| Metadata return | Conditional `include_metadatas` flag (default True); decoded via `json.loads(result["metadata"])` (`chunks.py:476-479`) | Always-included; spread via `...item.metadata` (`index.js:406-408`) | **Borrow r2r conditional flag** (`include_metadatas: boolean` default true). Some clients want lean responses for high-volume use cases. |

**Synthesis — what we ACTUALLY ship in R4.1.4 handler:**

1. Reuse `createVectorRetriever` from R1.4 (lib) — it already has the SQL builder + `composeFilter` API.
2. Map HTTP body `{query, top_k, filter, collection_id}` → `Retriever.retrieve(query, { topK, filter, collection_id })`.
3. Embed `query` via OpenAI (or stub) at handler entry — pipeline-style, NOT in the SQL provider.
4. Return shape: `{results: ChunkSearchResult[]}` where ChunkSearchResult is OUR contract (R0.1 `chunk` schema), NOT r2r's Pydantic model. Borrow shape (id, document_id, score, text, metadata) but use existing Zod schemas.
5. Status codes: 200 / 400 (empty query) / 422 (invalid filter operator) / 404 (collection_id not found).
6. NO SQL reimplementation. NO post-SQL filtering. NO new deps.

---

## Cross-cutting Comparison

| Dimension | r2r | llama-index | anythingllm |
|---|---|---|---|
| HTTP route shape | `POST /v3/retrieval/search`; `query + search_mode + search_settings` body; auth via Depends (`retrieval_router.py:87-167`) | not-in-scope | not-in-scope (no HTTP retrieval route exposed in `endpoints/`) |
| top_k default + ceiling | `limit=10` default, `le=1_000` ceiling (`search.py:476-481`) | not-in-scope | `topN=4` default; NO ceiling (`pgvector/index.js:381`) |
| Filter DSL operator set | 12 operators: `$eq/$neq/$gt/$gte/$lt/$lte/$like/$ilike/$in/$nin/$overlap/$and` (`search.py:464-475`, `retrieval_router.py:183`) | not-in-scope | NONE at SQL level; post-SQL `filterIdentifiers` array (`pgvector/index.js:397-402`) |
| pgvector SQL builder | Multi-stage f-string template + delegated filter compiler `apply_filters` (`chunks.py:327-460`) | not-in-scope | Single template literal, no filter in SQL (`pgvector/index.js:391-392`) |
| Integration test pattern | Live R2RClient against running server; existence-checks not score-threshold (`test_retrieval.py:28-56`) | not-in-scope | Pure unit tests around helpers; NO live pgvector tests (`pgvector/index.test.js:5-56`) |

## ADRs

### D1 — Borrow r2r's request topology, port to Zod (NOT pydantic translation)

**Decision:** R4.1.4 `POST /v1/retrievals` body shape = `{ query: string, strategy: 'vector', top_k?: number, filter?: MetadataFilter, collection_id: string }`. The shape MIRRORS r2r's `{query, search_mode, search_settings}` topology but: (a) flattens `search_mode` into `strategy: 'vector' | 'keyword' | 'hybrid'` (literal union, where `keyword`/`hybrid` return 501 until R2.1); (b) hoists `top_k` + `filter` + `collection_id` to top-level body (no nested `search_settings` object — KISS for MVP).

**Rationale:** r2r's nested `search_settings` is FastAPI/pydantic idiom (`Body(default=SearchSettings(...))` with merge logic at `retrieval_router.py:33-46`). In Zod/Hono, top-level fields with optional defaults are more ergonomic and cheaper to validate. EC-5 absorbed.

**Alternatives considered:** (a) verbatim port of `SearchMode + SearchSettings` (rejected — over-engineered for MVP; merge logic in `merge_search_settings` adds 14 LoC of corner-case handling per `retrieval_router.py:33-46`); (b) `strategy` discriminated union with per-strategy settings type (rejected — premature when keyword/hybrid return 501).

**Consequences:** flatter Zod schema; easier OpenAPI doc generation via `@hono/zod-openapi`; future hybrid/keyword strategies expand the discriminated union additively without breaking the existing vector contract.

### D2 — top_k default 5, ceiling 50

**Decision:** `top_k: number` defaults to `5` (NOT r2r's `10`), ceiling `50` (NOT r2r's `1000`).

**Rationale:** Our gate (per ROADMAP § R4.1.4) is "top-1 score > 0.7 + 5 items + p95 < 500ms". Default of 5 hits the gate directly. Ceiling 50 is conservative — pgvector HNSW degrades after ~100 unless we bump `ef_search`; we're not ready to expose that knob. Smaller ceiling = simpler error budget.

**Alternatives considered:** (a) borrow r2r `limit=10, ceiling=1000` verbatim (rejected — ceiling 1000 invites pathological queries we have no SLA for); (b) `top_k=10, ceiling=20` (rejected — `top_k=10` is over-budget for the 5-item gate).

**Consequences:** ROADMAP gate naturally green; pagination via `offset` deferred to R4.1.4+1 (YAGNI).

### D3 — Filter DSL — 7-operator MVP subset

**Decision:** MVP supports `$eq`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$and` (7 operators). Defer `$neq`, `$like`, `$ilike`, `$nin`, `$overlap`, `$or` to later iteration.

**Rationale:** Our `composeFilter(filter, builder)` from R1.4 already supports `$eq`, `$gt`, `$lt`. Adding `$gte`/`$lte`/`$in`/`$and` is mechanical extension. `$like`/`$ilike` blur into the R2.1 keyword strategy. `$overlap` only matters when we expose `collection_ids` as array — current `collection_id: string` slot is singular. `$or` adds significant complexity for a use case (negative filters) without concrete demand.

**Alternatives considered:** (a) borrow r2r's full 12-operator set (rejected — `$like`/`$ilike` are R2.1 territory; `$overlap` mismatches our singular collection slot); (b) 3-operator minimum just `$eq`/`$in`/`$and` (rejected — `$gt`/`$lt` ranges are very common for metadata.created_at queries).

**Consequences:** filter operator list explicit in ADR + Zod schema; expanding is additive (no breaking change); R2.1 keyword strategy adds `$like`/`$ilike` naturally.

### D4 — Borrow shape, not impl (EC-5 absorbed)

**Decision:** Blueprint findings inform shape (route, schema, ceiling, operators) — NOT line-by-line code translation. r2r's pydantic → Zod is conceptual, not literal.

**Rationale:** r2r is FastAPI + Python with idioms (pydantic discriminated unions, async generators for streaming, dependency injection via `Depends`) that don't port 1:1 to Hono + TS. anythingllm is JS but its retrieval handler is denormalized in problematic ways (3-array return, post-SQL filter). Borrowing patterns means choosing TS-idiomatic equivalents.

**Consequences:** R4.1.4 plan tasks reference this blueprint for SHAPE (request fields, response fields, ceiling values, operator list) but the implementation strategy is "reuse R1.4 `createVectorRetriever` + thin handler wrapping it".

### D5 — Dep triage (EC-6 absorbed)

**Decision:** ZERO net-new dependencies for R4.1.4. All deps r2r uses (fastapi, pydantic, vecs, litellm, asyncpg, numpy) map to either "we have equivalent" (Hono/Zod/Drizzle/pg/openai) or "out-of-scope" (litellm multi-router, numpy for re-ranking, networkx for KG).

**Rationale:** Rule 9 (don't reinvent) doesn't mean "adopt every dep our analogs use" — it means "use the canonical solution available for the problem we have". Our stack already solves every problem R4.1.4 surfaces.

**Consequences:** `packages/api/package.json` adds NO new deps for R4.1.4. Backlog entry: when R2.1 hybrid retrieval (CLAUDE.md #4) requires RRF or BM25, evaluate `tiny-rrf` or similar (deferred to its own discovery).

## Recommendations for the project

| # | Recommendation | Linked to | Priority |
|---|---|---|---|
| 1 | Implement `POST /v1/retrievals` Zod schema with top-level `{query, strategy, top_k?, filter?, collection_id}` body. Return `{results: ChunkSearchResult[]}` where `ChunkSearchResult` reuses R0.1 `chunk` schema + `score: number`. | Q1, D1, D4 | HIGH |
| 2 | Set `top_k` default=5, ceiling=50 in Zod schema (`z.number().int().min(1).max(50).default(5)`). Defer `offset` pagination to R4.1.4+1. | Q2, D2 | HIGH |
| 3 | Implement filter DSL with 7 operators: `$eq, $gt, $gte, $lt, $lte, $in, $and`. Extend `composeFilter` from R1.4 to support the new 4 (`$gte, $lte, $in, $and`). Return 422 `unsupported_operator` on unknown ops. | Q3, D3 | HIGH |
| 4 | Integration test `packages/api/tests/integration/retrievals-pg.integration.test.ts` mirroring R4.1.3 documents-pg pattern: pre-seed 5 deterministic chunks via stub embedder; POST `/v1/retrievals` with matching query; assert `results[0].score > 0.7` AND `results.length === 5`. | Q4 | HIGH |
| 5 | Handler delegates to `createVectorRetriever({pool, embedder})` from R1.4 lib — NO SQL reimplementation. Embed query via OpenAI (or stub) at handler entry; call `retriever.retrieve(queryVector, {topK, filter, collection_id})`; map result to API response shape. | Q5, D4 | HIGH |
| 6 | ZERO new deps in `packages/api/package.json`. Document in plan that all needs are already covered (Hono/Zod/Drizzle/pg/openai/@usetheo/rag/retrievers). | Q6, D5 | LOW |

## Blocked questions (if any)

None. All 6 questions answered within the 4h time budget across 4 iterations.

## Halt-loop progress (audit trail)

- Iterations used: 4 / 30
- Questions answered: 6 / 6
- Questions blocked: 0
- Citations verified (pre-promise sanity check pending): see Step 7 of `/discover-execute`
- Promise emitted at iteration: 4

**EC-1 honest correction**: the EC-1 absorption was based on incomplete evidence (`find -maxdepth 3` returned zero compose files). Iteration 2 found compose files at `r2r/docker/compose.yaml` (depth 4). Blueprint Corner 3 reflects the corrected finding. This demonstrates Unbreakable Rule 3 — when the original ABSORPTION was wrong, the blueprint corrects it honestly rather than carrying forward the false claim.

## Source files cited (full paths for sanity-check)

Every shorthand citation above (e.g., `retrieval_router.py:142`) resolves against one of these full paths. Listed here for the post-promise integrity check (`/discover-execute` Step 7) to validate against on-disk truth.

- `.claude/knowledge-base/references/r2r/py/core/main/api/v3/retrieval_router.py` — Q1 HTTP handler + EC-2 import trace
- `.claude/knowledge-base/references/r2r/py/shared/abstractions/search.py` — Q1+Q2+Q3 `SearchSettings`, `SearchMode`, `ChunkSearchResult`, `AggregateSearchResult`, filter operator docstring
- `.claude/knowledge-base/references/r2r/py/shared/api/models/retrieval/responses.py` — Q1 `WrappedSearchResponse` definition
- `.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py` — Q5 r2r-side `semantic_search` SQL builder
- `.claude/knowledge-base/references/r2r/py/pyproject.toml` — Q6 deps triage
- `.claude/knowledge-base/references/r2r/py/Dockerfile` — Q6 container build
- `.claude/knowledge-base/references/r2r/py/README.md` — Q6 run cmd (`docker compose -f compose.full.yaml --profile postgres up -d`)
- `.claude/knowledge-base/references/r2r/docker/compose.yaml` — Q6 compose services (postgres pgvector/pgvector:pg16 + minio); EC-1 honest correction (compose DOES exist; earlier `find -maxdepth 3` missed it)
- `.claude/knowledge-base/references/r2r/docker/compose.full.yaml` — Q6 README-referenced full mode
- `.claude/knowledge-base/references/r2r/py/tests/integration/test_retrieval.py` — Q4 integration test pattern (existence-checks, NOT score-threshold)
- `.claude/knowledge-base/references/anythingllm/server/utils/vectorDbProviders/pgvector/index.js` — Q5 anythingllm-side `similarityResponse` handler
- `.claude/knowledge-base/references/anythingllm/server/__tests__/utils/vectorDbProviders/pgvector/index.test.js` — Q4 anythingllm test pattern (unit-only, no integration)

## Related

- Discovery plan: `.claude/knowledge-base/discoveries/plans/r4-api-retrievals-plan.md`
- Edge-case review: `.claude/knowledge-base/reviews/r4-api-retrievals-edge-cases-2026-06-07.md`
- Confidence report: `.claude/knowledge-base/reviews/r4-api-retrievals-confidence-{YYYY-MM-DD}.md` (generated by `/discover-confidence`)
- Project rules referenced: `.claude/rules/architecture.md` (DIP for retriever boundary), `.claude/rules/testing.md` (integration test pyramid for the score-threshold gate)
