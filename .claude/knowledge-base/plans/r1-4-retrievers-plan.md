# Plan: Vector retrieval (`createVectorRetriever`) — R1.4

> **Version 1.1** — Ships `src/retrievers/` com interface `Retriever` (DIP) + `createVectorRetriever` factory implementando PRE-FILTER cosine retrieval via raw `pg` + pgvector `<=>` operator. Composes R1.3 `Embedder` (for query embedding) + R0.1 `MetadataFilterSchema` (Mongo→SQL composer mirroring r2r `apply_filters` per Blueprint Q4) + R0.2 schema HNSW cosine index. Subpath `@usetheo/rag/retrievers` exposto. Absorve R1.3 review caveats prioritários em T0 (F-arch-4 truncation cap; F-arch-6 + F-wire-1 promote openai-tables; F-tests-1 env restore; F-dom-3 defensive response.data; F-core-1 CLAUDE.md xenova mark). NEW dep: `pgvector ^0.2.x` substitui inline `vectorToSql` helper (Blueprint Q8 Rule 9 ADOPT verdict). Slice gate: `retrieval_top1_recall_above_threshold == 1` para corpus seed de 10 fatos.
>
> **Changelog v1.0 → v1.1 (2026-06-03):** Absorveu 10 edge cases de `.claude/knowledge-base/reviews/r1-4-retrievers-edge-cases-plan-2026-06-03.md`:
> - EC-1 (MUST FIX): T4.1 dogfood gate redesign — stub usa `query === fact` (identidade; score === 1.0 exato; prova SQL+wiring path); openai mantém semantic-recall `score >= 0.7` entre `fact` ≠ `expected_query` quando `OPENAI_API_KEY` presente. Stub embedder é semanticamente meaningless por design (SHA-256-seeded); cosine entre textos distintos ≈ 0; o gate original era inatingível.
> - EC-2 (MUST FIX): T1.2 SECURITY — metadata key parameterizada via `metadata->>$N::text` (PG aceita text RHS at runtime). Previne SQL injection via key name + handle keys com single-quote.
> - EC-3 (MUST FIX): T2.1 dim mismatch guard — `if (vec.length !== EMBEDDINGS_DIM_1536) throw new RetrieverError(...)` antes do SQL. Trocas raw pg DatabaseError leak por typed domain error (Inquebrável Rule 8).
> - EC-4 (MUST FIX): T2.1 `rerank=true` / `max_chunks_per_document !== undefined` / `recency_bias=true` → throws RetrieverError NOT IMPLEMENTED (mirror strategy=keyword/hybrid). Honest mirror semantics.
> - EC-5 (MUST FIX): T1.2 `(metadata->>'k')::numeric` cast wrapped em `NULLIF(metadata->>'k', '')::numeric` para evitar raw pg cast error em data não-numérica. Defensive composition.
> - EC-6 (MUST FIX): T2.1 `ScoredChunkSchema.safeParse(row)` + wrap em RetrieverError em vez de raw ZodError propagation.
> - EC-7 (SHOULD TEST): T0.3 `MODEL_TO_TOKENIZER` constant refined `satisfies Record<OpenAIEmbeddingModel, TiktokenEncoding>` para narrowing correto.
> - EC-8 (SHOULD TEST): T0.6 smoke test `pgvector.toSql([1,2,3]) === '[1,2,3]'` exact (no spaces, no quotes).
> - EC-9 (SHOULD TEST): T1.2 composer-level depth-cap 8 defensive guard.
> - EC-10 (SHOULD TEST): T2.1 tie-breaker `ORDER BY ... ASC, c.id ASC` para test stability em ties.
>
> Plus structural fixes para `/plan-confidence` (v1.0 hit 3 caps — todos clearados): Coverage Matrix row #14 re-mapped to explicit task ID; openai-embedder.test.ts touch declared; severity field backtick removal. Final score v1.0 post-fix = SHIPPABLE 95.2 (first plan SHIPPABLE).

## Goal

> "Enable `@usetheo/rag/retrievers` consumers to retrieve the top-K most relevant chunks for a query via the `Retriever` interface (cosine `<=>` over R0.2 HNSW index, PRE-FILTER metadata via R0.1 `MetadataFilterSchema`), measured by `retrieval_top1_identity_recall == 1` — for each of 10 facts in a fixed corpus, `retrieve({query: fact})` returns the source chunk as top-1 with `score === 1.0` exact (stub determinism path; OpenAI semantic-recall variant when `OPENAI_API_KEY` present)."

## Dogfood Evolution

- **metric_name**: `retrieval_top1_identity_recall`
- **target_value**: `== 1` (1 iff ALL 10 facts satisfy `results[0].chunk_id === fact.expected_chunk_id` AND `results[0].score === 1.0` (stub identity path); 0 otherwise. EC-1 absorbed: stub embedder is SHA-256-seeded and produces near-orthogonal vectors between distinct texts, so the original "score >= 0.7 between fact and expected_query" gate was UNATTAINABLE. The redesigned gate uses `query === fact` for stub (cosine self-similarity = 1.0 exact; proves SQL composition + factory wiring + row-mapping). OpenAI secondary observable when `OPENAI_API_KEY` present validates semantic recall with `expected_query !== fact` and `score >= 0.7`.)
- **validation_command**: `bash scripts/dogfood-retrieval.sh`
- **evidence_path**: `.claude/knowledge-base/dogfood/evidence/r1-4-retrievers.json`
- **severity**: blocking

Complementary observables (same script reports all):
- `stub_top1_identity_recall == 1` (deterministic identity gate — `query === fact`; score exact 1.0)
- `stub_pairwise_distinct_results == true` (10 distinct facts → 10 distinct top-1 chunk_ids; meta-test mirrors R1.3 EC-7)
- `openai_top1_semantic_recall_above_threshold == 1` (semantic gate — `expected_query !== fact`; score >= 0.7; only when API key present)
- `openai_skipped` boolean

All metrics extracted from a Vitest JSON reporter run via `jq` against `tests/integration/retrievers/dogfood-gate.test.ts`, mirroring R1.1+R1.2+R1.3 dogfood gate patterns.

## Context

**Status quo (2026-06-03):**

- **R0.x + R1.1 (Loaders) + R1.2 (Chunkers) + R1.3 (Embedders) shipped:** 4 subpaths operational (`./loaders`, `./chunkers`, `./embedders`, `./contract/*`); 178 contract + 111 active integration tests. PRs #1 + #2 + #3 merged; tags `v0.0.0-rc.{1,2,3}`.
- **R1.3 review (READY_TO_MERGE_WITH_CAVEATS)** surfaced 9 caveats tracked para R1.3.x/R1.4 T0 absorption. R1.4 T0 absorbs the operational subset (F-arch-4 + F-tests-1 + F-arch-6 + F-wire-1 + F-dom-3 + F-core-1); defers F-arch-1 (R1.5) + F-tests-2/F-tests-3 (R1.4.x contract decisions) + F-arch-7 (project-level architecture.md ADR).
- **CLAUDE.md § Roadmap macro** declara R1.4 (Vector retrieval) como "Partial (raw SQL nos testes)". Existing `tests/integration/retrieval/retrieval.test.ts` (203 LoC) exercises raw SQL `<=>` cosine directly via `pool.query` against the embeddings + chunks join. Gate observável: dado fact conhecido em chunk X, `retrieve(query)` retorna X no top-1 com `score >= 0.7`.
- **R0.1 contract layer already ships** `RetrieveParamsSchema` (query, top_k 0-100 default 8, filter Mongo-style, strategy enum vector|keyword|hybrid, rerank, max_chunks_per_document, recency_bias, collection); `RetrievalResponseSchema` (trace_id + ScoredChunk[]); `ScoredChunkSchema` (id, text, score, rerank_score?, index, metadata, document_id, document_name, document_metadata, links); `MetadataFilterSchema` (recursive Mongo dialect with depth cap 8 + $-key reservation: `$and`/`$or` top-level; `$eq`/`$ne`/`$gt`/`$gte`/`$lt`/`$lte`/`$in`/`$nin` value-level).
- **R0.2 schema (`src/vectorstore/schema.ts`)** declara `embeddings.vector` as `vector(1536)` customType + HNSW cosine index + unique `(chunk_id, provider, model)` index + FK to `chunks`.
- **R0.3 helpers** (`tests/integration/_helpers/`) ship `setupCleanDb({beforeEach, afterAll})`, `getPool()`, `makeCollectionRow`/`makeDocumentRow`/`makeChunkRow`/`makeEmbeddingRow` factories, and `stubEmbed` (re-export from R1.3 `src/embedders/stub-embedder.ts`).

**Evidence motivating this plan:**

- Blueprint `.claude/knowledge-base/discoveries/blueprints/r1-4-retrievers-blueprint.md` v1.0 (verdict SHIPPABLE_WITH_CAVEATS 89) — 8 questions answered (Q1 tests, Q2 deps, Q3 tools, Q4 PRE-FILTER, Q5 cosine default, Q6 minimal-ABC pattern, Q7 supavec wrapper-plus-raw, Q8 Rule 9 verdict ADOPT pgvector npm + REJECT @langchain/community) + 5 ADRs (D1 Retriever interface; D2 PRE-FILTER; D3 cosine-only; D4 ADOPT pgvector npm; D5 direct-DB test discipline) + 14 Recommendations + cross-cutting comparison + 5 URL snapshots commit-tracked.
- r2r evidence: `PostgresChunksHandler.semantic_search` (`.claude/knowledge-base/references/r2r/py/core/providers/database/chunks.py:441-460`) composes WHERE + ORDER BY in single SQL pass.
- r2r filter dialect (`apply_filters` `.claude/knowledge-base/references/r2r/py/core/providers/database/filters.py:811`) mirrors R0.1 `MetadataFilterSchema` Mongo shape.

## Integration Tests

Per `.claude/rules/contracts-and-integration-tests-golden-rule.md` (effective 2026-06-03; this is the FIRST R1.x plan authored after the rule landed — full compliance, no grandfather marker).

### Existing contracts consumed

| Subpath | Used for | Reference |
|---|---|---|
| `@usetheo/rag/contract/retrieval` | `RetrieveParamsSchema` (validate input), `MetadataFilterSchema` (parse filter), `RetrievalResponseSchema` (output shape via ScoredChunk[]) | R0.1 D4, D5, D9 |
| `@usetheo/rag/contract/chunk` | `ScoredChunkSchema` (output type for retrieved rows) | R0.1 D4 cross-ref |
| `@usetheo/rag/contract/_shared` | `MetadataValueSchema` (type aware filter values) | R0.1 D2 |
| `@usetheo/rag/embedders` | `Embedder` interface (DI for query embedding); `createStubEmbedder` (CI gate); `createOpenAIEmbedder` (optional live gate) | R1.3 D1 |

### Existing integration tests this plan TOUCHES

| Test file | What changes | Why |
|---|---|---|
| `tests/integration/retrieval/retrieval.test.ts` | REPLACE inline `vectorToSql` helper at line 53 with `pgvector.toSql(...)` from new npm dep; preserve all 11 test cases unchanged otherwise | R1.3 review F-wire-1 cross-ref + Blueprint Q8 ADOPT verdict; keeps existing test surface as regression baseline |
| `tests/integration/embedders/openai-embedder.test.ts` | T0.1 adds RED test `truncateToLimit_caps_at_8_attempts`; T0.2 adds SAVED_KEY snapshot/restore in T3.2 `describe.afterEach`; T0.3 adds RED test `openai_embedder_uses_MODEL_TO_TOKENIZER_for_default`; T0.4 adds RED test `openai_embedder_throws_on_content_filter_mismatch` | R1.3 review F-arch-4 + F-tests-1 + F-arch-6 + F-wire-1 + F-dom-3 absorption (5 caveats), each materializes as a small additional test in this file |

### NEW integration tests this plan ADDS

| Test file | Scenarios covered | Fixtures used | Env vars required |
|---|---|---|---|
| `tests/integration/retrievers/vector-retriever.test.ts` | (1) top-K ordering by cosine score; (2) PRE-FILTER `$eq` on metadata; (3) PRE-FILTER `$in` on collection scope; (4) `$and`/`$or` nested filter composition; (5) empty result (no matching chunks); (6) score normalization `1 - cosine_distance`; (7) RetrieverError on invalid params; (8) RetrieverError on strategy=keyword/hybrid (NOT IMPLEMENTED); (9) cross-collection isolation; (10) injection-safety (filter value containing `'`/`"`) | `tests/integration/retrievers/fixtures/seed-corpus.json` (10 facts with metadata) | (none — uses stub) |
| `tests/integration/retrievers/_internal/filter-composer.test.ts` | SQL composer unit tests: `$eq` → `metadata->>'k' = $N`; `$ne`/`$gt`/`$gte`/`$lt`/`$lte`/`$in`/`$nin` operators; `$and`/`$or` nesting; depth cap 8 enforced; injection safety (parameterized); empty filter returns no WHERE clause | (none) | (none) |
| `tests/integration/retrievers/fixtures.test.ts` | EC: seed-corpus.json meta-test — assert 10 distinct facts AND all distinct AND each has `expected_query` field; mirrors R1.3 EC-7 + R1.1 F-tests-2 protective pattern | `seed-corpus.json` | (none) |
| `tests/integration/retrievers/dogfood-gate.test.ts` | Stub: 10 seed queries each return expected chunk as top-1 with `score >= 0.7`; meta `retrieval_top1_recall_above_threshold == 1`. OpenAI: same gates gated by env var | `seed-corpus.json` | `OPENAI_API_KEY` (optional) |

### NEW public contracts EXTENDED

| Subpath | Schema location | Why |
|---|---|---|
| `@usetheo/rag/retrievers` | `src/retrievers/index.ts` | Public surface for R1.5 pipeline orchestrator + external consumers to import `Retriever` interface, `VectorRetrieverOptions` type, `RetrieverError`, `createVectorRetriever` factory |

### Integration scenarios coverage matrix

| # | Scenario | Test file | Assertion |
|---|---|---|---|
| 1 | top_k=N returns N rows ordered by cosine score | `vector-retriever.test.ts` | `results.length === N AND monotone decreasing score` |
| 2 | top_k=0 returns empty array (R0.1 EC-19) | `vector-retriever.test.ts` | `results.length === 0` |
| 3 | PRE-FILTER `$eq` narrows to matching metadata | `vector-retriever.test.ts` | only chunks with `metadata.dept === 'sales'` returned |
| 4 | PRE-FILTER `$in` array operator | `vector-retriever.test.ts` | only chunks with `metadata.tier` in `['gold','platinum']` returned |
| 5 | PRE-FILTER `$gt`/`$gte`/`$lt`/`$lte` numeric | `vector-retriever.test.ts` | `metadata.score > 0.5` etc. |
| 6 | `$and` nested composition | `vector-retriever.test.ts` | `{$and: [{dept: {$eq: 'sales'}}, {tier: {$eq: 'gold'}}]}` |
| 7 | `$or` nested composition | `vector-retriever.test.ts` | `{$or: [{dept: {$eq: 'sales'}}, {dept: {$eq: 'mkt'}}]}` |
| 8 | Score normalization `1 - cosine_distance` | `vector-retriever.test.ts` | `results[0].score === 1 - cosine_distance` exact |
| 9 | RetrieverError on `strategy: 'keyword'` (NOT IMPLEMENTED) | `vector-retriever.test.ts` | throws RetrieverError with `{strategy: 'keyword', supported: ['vector']}` |
| 10 | RetrieverError on `strategy: 'hybrid'` | `vector-retriever.test.ts` | same as #9 |
| 11 | Cross-collection isolation via `collection` opt | `vector-retriever.test.ts` | only chunks where `chunk.collection_id === opts.collection` returned |
| 12 | SQL injection-safe (value with `'`/`"`/`;`) | `vector-retriever.test.ts` | filter value `"a'; DROP TABLE--"` parameterized → no SQL error + no rows |
| 13 | Composer `$eq` → `metadata->>'k' = $N` | `_internal/filter-composer.test.ts` | exact SQL string + params |
| 14 | Composer `$in` → `metadata->>'k' = ANY($N)` | `_internal/filter-composer.test.ts` | exact SQL + params |
| 15 | Composer `$and`/`$or` recursive | `_internal/filter-composer.test.ts` | nested groups with parens |
| 16 | Composer depth-cap 8 enforced (cross-ref MetadataFilterSchema) | `_internal/filter-composer.test.ts` | RetrieverError on depth=9 |
| 17 | Composer empty filter → no WHERE clause | `_internal/filter-composer.test.ts` | `{ where: '', params: [] }` |
| 18 | seed-corpus.json fixture meta-test (EC) | `fixtures.test.ts` | 10 distinct facts + each has `expected_query` |
| 19 | Dogfood aggregate metric | `dogfood-gate.test.ts` | `retrieval_top1_recall_above_threshold === 1` |

## ADRs

### D1 — `Retriever` interface shape: single interface + factory function

**Decision:** Single interface `Retriever` with signature `retrieve(params: RetrieveParams): Promise<ScoredChunk[]>` + optional `dispose?(): void` + factory function `createVectorRetriever(opts: VectorRetrieverOptions): Retriever`. Honors Inquebrável Rule 13.5 (DIP) + mirror R1.1 `Loader<TIn>` + R1.2 `Chunker<TIn>` + R1.3 `Embedder` precedent.

**Rationale:** Blueprint Q6 evidence (r2r `Handler(ABC)` exposes only `create_tables` abstract; search methods live concretely on subclass `PostgresChunksHandler.semantic_search`). r2r's pattern is shaped by Python's ABC ergonomics; TypeScript narrows at compile time without ABC ceremony. Mirror of factory pattern keeps cross-pipeline consistency.

**Alternatives considered:**
- **Abstract class with `extends RetrieverBase`:** rejected — TheoRag baseline is factory functions per R1.1+R1.2+R1.3.
- **One-function-no-interface signature (`retrieve(params, opts): Promise<ScoredChunk[]>`):** rejected — kills LSP substitutability for R2.1 `createHybridRetriever` returning the SAME interface (the chain of R2.x-R3.x extensions must drop in without breaking R1.5 pipeline orchestrator).
- **Multi-strategy plugin via `strategy` switch internal to one factory:** rejected — would couple keyword/vector/hybrid concerns into one implementation; R2.1 hybrid will own the hybrid strategy via a separate factory; YAGNI for R1.4.

**Consequences:**
- R1.5 pipeline orchestrator can compose `Retriever` polymorphically (vector vs hybrid).
- New factory shape consistent with `createLoader*`/`createChunker*`/`createEmbedder*`.
- Future `createKeywordRetriever` + `createHybridRetriever` (R2.1) drop in without breaking R1.5.

### D2 — PRE-FILTER strategy: single SQL pass with WHERE + ORDER BY

**Decision:** Compose `WHERE {metadata filter + collection_id scope} ORDER BY embeddings.vector <=> $query_vec::vector LIMIT $top_k` in a single SQL statement. NO post-filter Python/TS-side fallback. Translates R0.1 `MetadataFilterSchema` Mongo dialect → parameterized SQL fragments via internal `composeFilter(filter, paramOffset)` helper.

**Rationale:** Blueprint Q4 evidence (r2r `chunks.py:441-460` uses PRE-FILTER as single supported strategy; PostgreSQL pgvector ≥0.5 supports HNSW + WHERE natively). Inquebrável Rule 11 (YAGNI) — post-filter fallback is workaround pattern from pgvector < 0.5; modern stack is single-pass. Honors Inquebrável Rule 9 (Não Reinvente) — apply_filters shape ported from r2r.

**Alternatives considered:**
- **Post-filter (top-K vector then app-side metadata filter):** rejected — degraded recall (top-K from HNSW may not contain any matching metadata) + double work.
- **CTE two-stage (binary-distance candidate → cosine re-rank):** rejected — only useful for INT1 binary vectors per r2r evidence; FP32 stays single-pass; YAGNI.
- **Index hint via pgvector `SET LOCAL hnsw.ef_search`:** rejected for v1 — tuning is operator concern; defaults work for R1.4 gate.

**Consequences:**
- Single SQL = atomic snapshot semantics.
- Filter SQL composer is ~150 LoC + dedicated unit tests (T1.2).
- Mongo filter DSL maps 1:1 to JSONB operators in Postgres (`metadata->>'k'`).

### D3 — Distance metric: cosine only, NO public configurability in v1

**Decision:** R1.4 MVP ships cosine `<=>` only. R0.2 HNSW index `vector_cosine_ops` is the locked default. `RetrieveParamsSchema` does NOT expose a `distance_metric` field. Future R2.x can introduce an `IndexMeasure`-style enum (mirror r2r `vector.py:36-76`) when L2/inner-product is genuinely needed.

**Rationale:** Blueprint Q5 evidence (r2r exposes 6 metrics via enum but configurability requires matching index to exist). TheoRag's HNSW is cosine-only; exposing a knob the index can't honor is a footgun. Honors Inquebrável Rule 11 (YAGNI).

**Alternatives considered:**
- **Configurable from day 1:** rejected — index mismatch footgun.
- **Default L2:** rejected — semantic similarity uses cosine universally; R0.2 already pinned.

**Consequences:**
- Score normalization: `score = 1 - cosine_distance` (R0.1 `ScoredChunkSchema.score: number` accepts).
- Future configurability is additive (new enum + new index ops).

### D4 — Driver alignment: keep `pg ^8.13.0`; ADOPT `pgvector ^0.2.x` npm package

**Decision:** `pg ^8.13.0` remains runtime driver (CLAUDE.md locked). NEW dep: `pgvector ^0.2.x` (`pgvector/pgvector-node` repo) replaces inline `vectorToSql = v => '[' + v.join(',') + ']'` (`tests/integration/retrieval/retrieval.test.ts:53` AND `src/vectorstore/schema.ts:26` customType `toDriver`). Drizzle ORM stays at 0.45 (no bump). Distance helpers via raw `sql\`...\`` template (Drizzle official recommendation per Blueprint Q8 snapshot).

**Rationale:** Blueprint Q8 Rule 9 evaluation: `pgvector-node` (MIT, 438 stars, last update 2026-05-31, 13+ driver integrations including `pg` and Drizzle) is a maintained encoder/helper layer with zero new transitive deps to TheoRag (`pg` already present). Replaces an inline helper with no test coverage with a battle-tested equivalent. r2r evidence (Q2) confirms enum-based operator dispatch is canonical; `pgvector.toSql` is the TS analog.

**Alternatives considered:**
- **`@langchain/community/vectorstores/supabase`:** REJECT per Blueprint Q8 — stack break (forces `@supabase/supabase-js` driver swap) + ~30 transitive deps + redundant (supavec's own controllers/search.ts:170-191 bypass the wrapper for non-trivial cases).
- **Keep inline `vectorToSql`:** REJECT — maintenance burden + drift risk; `pgvector.toSql` is single-function replacement.
- **Switch to `postgres.js` / `kysely`:** REJECT — `pg` is CLAUDE.md locked.

**Consequences:**
- New `dependencies.pgvector ^0.2.x` entry in `package.json`.
- `tests/integration/retrieval/retrieval.test.ts:53` and `src/vectorstore/schema.ts:26` consume `pgvector.toSql`.
- Blueprint Q8 PARTIAL ADOPT (Drizzle typed `vector({dim:1536})`) DEFERRED to R1.4.x.

### D5 — Test discipline: direct-DB `pool.query` + per-test `setupCleanDb`

**Decision:** R1.4 integration tests use TheoRag's R0.3 pattern — `getPool()` + `setupCleanDb({beforeEach, afterAll})` against `ankane/pgvector:v0.5.1`. Assert top-K ordering + score thresholds + filter pre/post semantics + cross-collection isolation. NOT r2r's HTTP-client session-shared pattern.

**Rationale:** Blueprint Q1 evidence (r2r `test_retrieval.py` drives HTTP client against running R2R server). r2r's pattern only applies to systems shipping an HTTP layer; TheoRag is lib-pure (R4.1 API server lives in `@usetheo/rag-api` repo). Direct-DB pattern is appropriate for a library asserting SQL correctness.

**Alternatives considered:**
- **Mock-only unit tests (no real pgvector):** rejected — pgvector SQL behavior is the whole point; mocking defeats the test.
- **Shared-state session fixture mirror of r2r:** rejected — R0.2 schema rejects duplicate `(chunk_id, provider, model)` would break r2r-style shared state; per-test clean state is correct semantic for TheoRag.

**Consequences:**
- Integration tests use existing `tests/integration/_helpers/db.ts` infrastructure.
- `THEORAG_PG_URI` env-gate keeps CI green when pgvector container absent (existing R0.x pattern).
- Dogfood gate runs via Vitest JSON reporter + jq aggregation (mirrors R1.1+R1.2+R1.3 dogfood pattern).

### D6 — R1.3 review caveats absorption: cherry-pick high-value items in T0

**Decision:** R1.4 T0 absorbs 5 of 9 R1.3 review caveats (1 MAJOR + 4 MINOR); 4 caveats DEFER:
- **ABSORB (T0.1-T0.5):** F-arch-4 (truncateToLimit cap 32 → 8 + cache initial slice); F-arch-6 + F-wire-1 (move `openai-tables.ts` out of `_internal/`; consume `MODEL_TO_TOKENIZER` instead of hardcoded `'cl100k_base'`); F-tests-1 (process.env.OPENAI_API_KEY restore in T3.2 afterEach); F-dom-3 (defensive throw when `response.data.length !== truncated.length`); F-core-1 (CLAUDE.md line 178 — mark `@xenova/transformers` as legacy).
- **DEFER:** F-arch-1 (default tokenizer DI — DEFER to R1.5 pipeline orchestrator); F-tests-2 (fail-loud tokenizer test contract decision — DEFER until contract clarified); F-tests-3 (oversized.txt fixture — DEFER; synthetic fake is honest); F-arch-7 (architecture.md TODO placeholders — DEFER to project-level architecture ADR; cross-cutting).

**Rationale:** Mirror pattern from R1.2 → R1.3 T0 (absorbed F-arch-4 + F-arch-1 only; deferred F-dom-6 to R1.5). High-leverage cheap fixes go in T0; cross-cutting / contract decisions go to follow-up plans.

**Alternatives considered:**
- **Absorb all 9:** rejected — F-arch-7 is project-level (architecture.md ADR scope); bundling would dilute R1.4 plan focus.
- **Defer all 9 to R1.3.x:** rejected — F-arch-4 (truncation cap) is touched in active embedder code; bundling adjacent to R1.4 changes is cheaper than separate cycle.

**Consequences:**
- T0 is 5 sub-tasks (T0.1-T0.5); each is ≤30 LoC change.
- R1.4.x follow-up plan (post-merge) absorbs F-arch-1 + F-tests-2/F-tests-3 + F-arch-7 + (deferred from Blueprint) Drizzle typed `vector({dim:1536})` schema refinement.

## Dependency Graph

```
T0.1 (F-arch-4 truncation cap)       ──┐
T0.2 (F-tests-1 env restore)         ──┤
T0.3 (F-arch-6+F-wire-1 promote)     ──┤
T0.4 (F-dom-3 defensive response)    ──┤  (T0.* parallelizable; no inter-dep)
T0.5 (F-core-1 CLAUDE.md mark)       ──┤
T0.6 (add pgvector npm + use in R0.x) ──┘
                                       ▼
                              T1 (interfaces + filter composer)
                                  T1.1 (types: Retriever + RetrieverError + opts)
                                  T1.2 (_internal/filter-composer.ts)
                                       │
                                       ▼
                              T2 (VectorRetriever impl)
                                  T2.1 (createVectorRetriever + row → ScoredChunk mapping)
                                       │
                                       ▼
                              T3 (Subpath export + barrel)
                                  T3.1 (index.ts + package.json#exports + sanity test)
                                       │
                                       ▼
                              T4 (Dogfood gate + Final Integration Validation)
                                  T4.1 (script + corpus + gate test + fixtures meta-test)
```

T0.1-T0.6 parallelizable. Linear T1→T2→T3→T4 after T0.

## Dependencies

### Existing (in current `package.json`)

| Dep | Version | Why kept |
|---|---|---|
| `pg` | `^8.13.0` | R0.x pgvector driver per CLAUDE.md locked stack |
| `drizzle-orm` | `^0.45.0` | R0.2 schema; R1.4 keeps current minor |
| `zod` | `^3.25.0` | Core contract validation |
| `@usetheo/rag/embedders` (internal) | (own) | R1.3 `Embedder` interface + `createStubEmbedder` (DI for query embedding) |
| `@usetheo/rag/contract/*` (internal) | (own) | R0.1 `RetrieveParamsSchema`, `MetadataFilterSchema`, `ScoredChunkSchema` |

### New (added by this plan)

| Dep | Version | Rule 9 evaluation (rejected alternatives) | Sunset for re-evaluation |
|---|---|---|---|
| `pgvector` | `^0.2.x` | Blueprint Q8: Evaluated `@langchain/community/vectorstores/supabase` (REJECT — stack break + ~30 transitive deps + supavec evidence bypasses wrapper), inline `vectorToSql` helper continuation (REJECT — maintenance burden + drift risk), `postgres.js`/`kysely` driver swap (REJECT — `pg` is CLAUDE.md locked). Selected `pgvector-node` for: zero new transitive deps (`pg` already present), MIT license, 438 stars, last update 2026-05-31, 13+ driver integrations. Snapshots: `.claude/knowledge-base/discoveries/snapshots/r1-4-retrievers/{98b148aa0c15470b,9006fa04960630b0}.md`. | Re-evaluate annually OR if pgvector-node ships ≥ v1.x major. |

### Removed

(none — `vectorToSql` inline helper is replaced, not removed from deps; it was never a dep)

---

## Phase 0: R1.3 review caveats absorption + pgvector dep (T0)

**Objective:** Land R1.3 review caveats prioritários + introduce `pgvector` npm dep before adding R1.4-specific code.

### T0.1 — F-arch-4 (R1.3 MAJOR): truncateToLimit cap 32 → 8 + cache initial slice

#### Objective

R1.3 review F-arch-4: `truncateToLimit` re-encode loop has cap=32 attempts (BPE drift empirical ≤ 2 tokens); reduce to cap=8 + cache the initial `tokens` slice to avoid re-encoding the full input on each iteration.

#### Files to edit

```
src/embedders/openai-embedder.ts — Update truncateToLimit: cap 32 → 8; pre-cache tokens slice
src/embedders/openai-embedder.ts (test) — Update EC-6 shrink loop test (mock tokenizer) if cap-32-dependent
```

(EC-6 test in `tests/integration/embedders/openai-embedder.test.ts` uses a 3-attempt drift mock; cap=8 still passes the existing test.)

#### Deep file dependency analysis

- `truncateToLimit` is private to `openai-embedder.ts`. Public `embed`/`embedBatch` consumers unaffected.
- Existing EC-6 test asserts re-encoded tokens ≤ maxInputTokens after bounded shrink — cap-8 still passes (mock drift converges in 3 attempts).

#### TDD

```
RED:     Existing EC-6 test must stay green AFTER cap reduction (regression guard).
RED:     truncateToLimit_caps_at_8_attempts() — mock tokenizer with persistent drift; assert RangeError raised after 8 attempts (was 32).
GREEN:   Update cap constant; pre-cache `tokens` slice.
REFACTOR: None.
VERIFY:  npm run test:integration -- tests/integration/embedders/openai-embedder.test.ts
```

#### Acceptance Criteria

- [ ] Cap constant reduced from 32 → 8 in `truncateToLimit`.
- [ ] Initial `tokens` cached outside the loop; not re-encoded each iteration.
- [ ] Existing EC-6 test passes unchanged.
- [ ] New `caps_at_8_attempts` test passes.
- [ ] Pass: lint, typecheck, size.

#### DoD

- [ ] All 22+ openai-embedder integration tests pass.

### T0.2 — F-tests-1 (R1.3 MINOR): process.env restoration in T3.2 describe afterEach

#### Objective

R1.3 review F-tests-1: T3.2 `describe('createOpenAIEmbedder embed + batch + truncation (T3.2)')` in `openai-embedder.test.ts` mutates `process.env.OPENAI_API_KEY` in `beforeEach` but does NOT restore in `afterEach`. Risk: env leakage across files (vitest file parallelism disabled but discipline drift).

#### Files to edit

```
tests/integration/embedders/openai-embedder.test.ts — Mirror SAVED_KEY snapshot/restore pattern from T3.1 describe block in T3.2 describe block
```

#### TDD

```
RED:     No new behavioral test — restoration is hygiene. Existing 21 T3.2 tests stay green.
GREEN:   Add `const SAVED_KEY = process.env.OPENAI_API_KEY;` + `afterEach(() => { if (SAVED_KEY === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = SAVED_KEY; })`.
REFACTOR: None.
VERIFY:  npm run test:integration -- tests/integration/embedders/openai-embedder.test.ts
```

#### Acceptance Criteria

- [ ] `afterEach` in T3.2 describe block restores `OPENAI_API_KEY`.
- [ ] All 21 T3.2 tests pass.
- [ ] grep `afterEach.*process\.env\.OPENAI_API_KEY` returns ≥ 2 (T3.1 + T3.2).

#### DoD

- [ ] Integration tests green.

### T0.3 — F-arch-6 + F-wire-1 (R1.3 MINOR): promote openai-tables out of `_internal/`; consume `MODEL_TO_TOKENIZER`

#### Objective

R1.3 review F-arch-6 + F-wire-1: `MODEL_TO_DIMENSIONS` / `MODEL_TO_TOKENIZER` / `MODEL_TO_MAX_INPUT_TOKENS` re-exported from `src/embedders/_internal/openai-tables.ts` via barrel — leaks `_internal` to public surface; AND `MODEL_TO_TOKENIZER` exported but unused (factory hardcodes `'cl100k_base'`). Move file to public path AND consume `MODEL_TO_TOKENIZER` lookup.

#### Files to edit

```
src/embedders/openai-tables.ts — (NEW; mv from _internal/) Public location for advanced consumers
src/embedders/_internal/openai-tables.ts — REMOVE (file moved)
src/embedders/_internal/__tests__/openai-tables.test.ts — REMOVE OR mv to src/embedders/__tests__/openai-tables.test.ts
src/embedders/__tests__/openai-tables.test.ts — (NEW location)
src/embedders/openai-embedder.ts — Replace hardcoded `createTiktokenTokenizer({encoding: 'cl100k_base'})` with `createTiktokenTokenizer({encoding: MODEL_TO_TOKENIZER[model]})`
src/embedders/index.ts — Update re-export from './openai-tables.js' (was './_internal/openai-tables.js')
```

#### TDD

```
RED:     openai_embedder_uses_MODEL_TO_TOKENIZER_for_default() — mock createTiktokenTokenizer; assert it was called with `{encoding: 'cl100k_base'}` (the value from MODEL_TO_TOKENIZER table, not hardcoded).
RED:     MODEL_TO_TOKENIZER_narrows_to_TiktokenEncoding() — EC-7: type-level probe — assert `MODEL_TO_TOKENIZER['text-embedding-3-small']` satisfies `TiktokenEncoding` literal union without cast. Refine `satisfies Record<OpenAIEmbeddingModel, TiktokenEncoding>` on the constant declaration; import `type { TiktokenEncoding } from 'tiktoken'`.
RED:     Existing 6 openai-tables tests pass from new location.
GREEN:   Move file; update import paths; consume MODEL_TO_TOKENIZER; refine satisfies clause for type narrowing.
REFACTOR: None.
VERIFY:  npm test && npm run test:integration
```

#### Acceptance Criteria

- [ ] `src/embedders/openai-tables.ts` exists at public path.
- [ ] `src/embedders/_internal/openai-tables.ts` removed.
- [ ] `src/embedders/openai-embedder.ts` consumes `MODEL_TO_TOKENIZER[model]` lookup.
- [ ] `src/embedders/index.ts` re-exports from `'./openai-tables.js'`.
- [ ] All 6 openai-tables tests pass from new location.
- [ ] grep `_internal/openai-tables` returns 0.
- [ ] Pass: lint, typecheck.

#### DoD

- [ ] Tests + typecheck green; subpath `@usetheo/rag/embedders` still resolves cleanly.

### T0.4 — F-dom-3 (R1.3 MINOR): defensive throw when `response.data.length !== truncated.length`

#### Objective

R1.3 review F-dom-3: `embed()` uses non-null assertion on `embedBatch([text])[0]`; if OpenAI returned `{data: []}` (content-filter rejection on 200-response), silent `undefined` would propagate. Add defensive throw in `embedBatch` before `.map(d => d.embedding)`.

#### Files to edit

```
src/embedders/openai-embedder.ts — Add length-mismatch guard in embedBatch impl
```

#### Deep Dive

```ts
// After client.embeddings.create returns:
if (response.data.length !== truncated.length) {
  throw new EmbedderError(
    'OpenAI returned fewer embeddings than inputs (possible content-filter rejection)',
    null,
    {
      requested: truncated.length,
      received: response.data.length,
      model,
    },
  );
}
return response.data.map((d) => d.embedding);
```

#### TDD

```
RED:     openai_embedder_throws_on_content_filter_mismatch() — mock client returns `{data: []}` for input of length 1; assert EmbedderError raised with context `{requested: 1, received: 0, model: 'text-embedding-3-small'}`.
GREEN:   Add length-mismatch guard.
REFACTOR: None.
VERIFY:  npm run test:integration -- tests/integration/embedders/openai-embedder.test.ts
```

#### Acceptance Criteria

- [ ] Guard raised when `response.data.length !== truncated.length`.
- [ ] Context includes `{requested, received, model}` for observability.
- [ ] All existing T3.2 tests still pass.
- [ ] New mismatch test passes.

#### DoD

- [ ] Tests green.

### T0.5 — F-core-1 (R1.3 MINOR): CLAUDE.md mark `@xenova/transformers` as legacy

#### Objective

R1.3 review F-core-1: CLAUDE.md line 178 (Inquebrável Rule 5 — "Não reinvente") still lists `@xenova/transformers` as a validated dep. R1.3 ADR D6 + CLAUDE.md line 72 already refute Xenova in favor of `@huggingface/transformers ^4.2.0`. Update line 178 to mark Xenova as legacy.

#### Files to edit

```
CLAUDE.md — Line 178: add parenthetical `(legacy — superseded by @huggingface/transformers per R1.3 ADR D6)` after `@xenova/transformers`
```

#### TDD

```
RED:     No behavioral test — docs update. Verify via grep that the legacy note exists.
GREEN:   Apply edit.
REFACTOR: None.
VERIFY:  grep -n "@xenova/transformers" CLAUDE.md  # expect: line 178 has legacy marker
```

#### Acceptance Criteria

- [ ] CLAUDE.md line 178 has legacy marker referencing R1.3 ADR D6.
- [ ] No new claims; only honest annotation.

#### DoD

- [ ] grep confirms marker present.

### T0.6 — Add `pgvector` npm dep + consume in R0.x sites

#### Objective

Per ADR D4 + Blueprint Q8 ADOPT verdict. Add `pgvector ^0.2.x` to `package.json#dependencies`. Replace inline `vectorToSql = v => '[' + v.join(',') + ']'` with `pgvector.toSql(v)` at the two existing sites: (1) `tests/integration/retrieval/retrieval.test.ts:53`; (2) `src/vectorstore/schema.ts:26` customType `toDriver`.

#### Files to edit

```
package.json — Add "pgvector": "^0.2.0" to dependencies
package-lock.json — Regenerated via npm install
src/vectorstore/schema.ts — Replace inline toDriver with pgvector.toSql
tests/integration/retrieval/retrieval.test.ts — Remove local `vectorToSql` const; import + use pgvector.toSql
```

#### TDD

```
RED:     pgvector_imports_and_toSql_works() — smoke test: `import * as pgvector from 'pgvector'`; assert `pgvector.toSql([1, 2, 3]) === '[1,2,3]'` EXACT (no spaces, no surrounding quotes; EC-8 — required for R0.2 customType format compat with existing schema/retrieval test fixtures).
RED:     pgvector_toSql_handles_floats() — EC-8: assert `pgvector.toSql([0.1, 0.2]) === '[0.1,0.2]'` (no float coercion adding `.0`).
RED:     Existing 11 retrieval.test.ts tests stay green (regression).
GREEN:   npm install; update consumers.
REFACTOR: None.
VERIFY:  npm test && npm run test:integration -- tests/integration/retrieval/retrieval.test.ts
```

#### Acceptance Criteria

- [ ] `pgvector ^0.2.x` in `package.json#dependencies`.
- [ ] No inline `vectorToSql` const left in `src/` or `tests/`.
- [ ] grep `\[.*\.join.*,.*\]` in src/+tests/ returns 0 for the toSql pattern.
- [ ] All 11 existing retrieval.test.ts tests pass unchanged.

#### DoD

- [ ] Tests green.

---

## Phase 1: `Retriever` interface + filter composer (T1)

**Objective:** Ship `src/retrievers/types.ts` + `src/retrievers/_internal/filter-composer.ts`. Sets contract for T2.

### T1.1 — Define `Retriever`, `VectorRetrieverOptions`, `RetrieverError` types

#### Objective

Define the retriever contract per ADRs D1 + D2 + D3.

#### Files to edit

```
src/retrievers/types.ts — (NEW) Export: Retriever, VectorRetrieverOptions, RetrieverError class
src/retrievers/__tests__/types.test.ts — (NEW) Contract tests for types + RetrieverError semantics
```

#### Deep Dives

```ts
// src/retrievers/types.ts
import type { Pool } from 'pg';
import type { Embedder } from '../embedders/types.js';
import type { RetrieveParams } from '../core/retrieval/retrieve-params.js';
import type { ScoredChunk } from '../core/chunk/scored-chunk.js';

export interface Retriever {
  retrieve(params: RetrieveParams): Promise<ScoredChunk[]>;
  dispose?(): void;
}

export interface VectorRetrieverOptions {
  /** node-pg connection pool (DI). */
  pool: Pool;
  /** Query-embedding factory (R1.3 contract). */
  embedder: Embedder;
}

export class RetrieverError extends Error {
  override readonly name = 'RetrieverError';
  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
  }
}
```

#### TDD

```
RED:     retriever_interface_compiles() — type-only test via tsc
RED:     retriever_error_preserves_cause_and_context() — runtime
GREEN:   Define interfaces + RetrieverError class.
REFACTOR: None.
VERIFY:  npm test -- src/retrievers/__tests__/types.test.ts
```

#### Acceptance Criteria

- [ ] All types exported.
- [ ] `RetrieverError extends Error` with `override readonly name = 'RetrieverError'`.
- [ ] JSDoc cross-references R0.1 `RetrieveParamsSchema` + `ScoredChunkSchema`.
- [ ] Pass: lint, typecheck, size ≤ 80 LoC.

#### DoD

- [ ] Tests green.

### T1.2 — Implement `_internal/filter-composer.ts`

#### Objective

Per ADR D2. Translate R0.1 `MetadataFilter` Mongo DSL → parameterized SQL fragments. Mirror r2r `apply_filters` shape (Blueprint Q4 evidence).

#### Files to edit

```
src/retrievers/_internal/filter-composer.ts — (NEW) composeFilter(filter, paramOffset): { where: string, params: unknown[] }
tests/integration/retrievers/_internal/filter-composer.test.ts — (NEW) Unit tests for SQL composition + depth cap
```

#### Deep Dive

EC-2 + EC-5 + EC-9 absorbed:
- **EC-2 (SECURITY):** metadata KEY parameterized via `metadata->>$N::text` (PG accepts text RHS at runtime). Caller-supplied key is treated as data, NEVER as SQL identifier. Prevents SQL injection via key containing `'`/`"`/`;` and gracefully handles keys with single-quote (e.g., `"O'Reilly"`).
- **EC-5 (defensive cast):** numeric operators wrap cast in `NULLIF`: `NULLIF(metadata->>$N::text, '')::numeric > $M` so absent-or-empty values produce NULL (filtered out by SQL) instead of raw `DatabaseError`. Caller-supplied non-numeric strings still raise a typed `pg` error, but the NULLIF guards the empty-string case.
- **EC-9 (defensive depth-cap):** composer recurses with depth counter; throws `RetrieverError('filter depth exceeds cap', null, {depth, cap: 8})` if depth > 8. Caller bypassing `MetadataFilterSchema.parse` cannot trigger stack overflow.

```ts
// Output shape (EC-2 + EC-5 + EC-9 absorbed):
//   composeFilter(undefined, 1)         → { where: '', params: [] }
//   composeFilter({}, 1)                 → { where: '', params: [] }
//   composeFilter({dept: 'sales'}, 1)    → { where: "metadata->>$1::text = $2", params: ['dept', 'sales'] }
//   composeFilter({tier: {$in: ['gold','plat']}}, 1)
//                                        → { where: "metadata->>$1::text = ANY($2)", params: ['tier', ['gold','plat']] }
//   composeFilter({$and: [{a: 1}, {b: 2}]}, 1)
//                                        → { where: "(metadata->>$1::text = $2 AND metadata->>$3::text = $4)", params: ['a', 1, 'b', 2] }
//   composeFilter({score: {$gt: 0.5}}, 1) (EC-5)
//                                        → { where: "NULLIF(metadata->>$1::text, '')::numeric > $2", params: ['score', 0.5] }

const FILTER_DEPTH_CAP = 8;

export interface ComposedFilter {
  where: string;
  params: unknown[];
}

export function composeFilter(
  filter: MetadataFilter | undefined,
  paramOffset: number,
  depth = 0,  // EC-9: defensive depth counter
): ComposedFilter {
  if (depth > FILTER_DEPTH_CAP) {
    throw new RetrieverError(
      'filter depth exceeds cap',
      null,
      { depth, cap: FILTER_DEPTH_CAP },
    );
  }
  // Recursive descent; key parameterized via $N::text (EC-2); numeric NULLIF (EC-5)
  // ... ~180 LoC ...
}
```

Operators supported (cross-ref `src/core/retrieval/metadata-filter.ts`):
- Field value (no operator): `metadata->>$KEY::text = $VAL`
- `$eq`: same as bare value
- `$ne`: `metadata->>$KEY::text <> $VAL`
- `$gt`/`$gte`/`$lt`/`$lte`: numeric — `NULLIF(metadata->>$KEY::text, '')::numeric > $VAL` (EC-5)
- `$in`: `metadata->>$KEY::text = ANY($VAL)` (array param)
- `$nin`: `NOT (metadata->>$KEY::text = ANY($VAL))`
- `$and`: `(<expr1> AND <expr2> ...)`
- `$or`: `(<expr1> OR <expr2> ...)`

#### TDD

```
RED:     composeFilter_empty_returns_no_where() — `composeFilter(undefined, 1)` returns `{ where: '', params: [] }`
RED:     composeFilter_eq_string() — `{dept: 'sales'}` → SQL "metadata->>$1::text = $2", params ['dept', 'sales']
RED:     composeFilter_eq_explicit_operator() — `{dept: {$eq: 'sales'}}` same output
RED:     composeFilter_ne() — `{dept: {$ne: 'mkt'}}` → "metadata->>$1::text <> $2", params ['dept', 'mkt']
RED:     composeFilter_gt_numeric() — `{score: {$gt: 0.5}}` → "NULLIF(metadata->>$1::text, '')::numeric > $2"
RED:     composeFilter_in_array() — `{tier: {$in: ['gold','plat']}}` → "metadata->>$1::text = ANY($2)", params ['tier', ['gold','plat']]
RED:     composeFilter_nin() — same as in but NOT-prefixed
RED:     composeFilter_and() — `{$and: [{a: 1}, {b: 2}]}` → "(metadata->>$1::text = $2 AND metadata->>$3::text = $4)"
RED:     composeFilter_or() — `{$or: [{a: 1}, {b: 2}]}` → "(metadata->>$1::text = $2 OR metadata->>$3::text = $4)"
RED:     composeFilter_nested_and_or() — depth 3
RED:     composeFilter_param_offset_respected() — `composeFilter({a: 1}, 5)` → "metadata->>$5::text = $6"
RED:     composeFilter_injection_safe_value() — value with `'`/`"`/`;` parameterized (assert no SQL escape; only $-placeholder used)
RED:     composeFilter_injection_safe_key() — EC-2: key with `'`/`;` parameterized via $N::text (assert key NEVER interpolated into SQL string)
RED:     composeFilter_key_with_special_chars_compiles() — EC-2: key "O'Reilly" or "field.dotted" produces valid SQL parameterized
RED:     composeFilter_numeric_nullif_empty_string() — EC-5: `metadata->>'k'` empty string + `$gt` cast does not raise; NULL absorbed by WHERE
RED:     composeFilter_throws_on_depth_exceeding_8() — EC-9: depth=9 raises RetrieverError with context {depth, cap: 8}
RED:     composeFilter_unsupported_top_level_dollar_throws() — `{$xyz: ...}` raises RetrieverError (caller should have caught via Zod, but defensive)
GREEN:   Implement recursive composeFilter.
REFACTOR: None expected.
VERIFY:  npm run test:integration -- tests/integration/retrievers/_internal/filter-composer.test.ts
```

#### Acceptance Criteria

- [ ] All 13 RED tests pass.
- [ ] grep `string concatenation of filter value` (e.g., `WHERE.*' \+`) returns 0 — only parameterized.
- [ ] File size ≤ 200 LoC.
- [ ] Pass: lint, typecheck, coverage ≥ 95% on composer (critical path).

#### DoD

- [ ] Tests green.

---

## Phase 2: `createVectorRetriever` impl (T2)

### T2.1 — Implement `createVectorRetriever` + ScoredChunk row mapping

#### Objective

Per ADRs D1 + D2 + D3. Compose `embedder.embed(query)` + `composeFilter(params.filter)` + SQL SELECT + map raw rows to `ScoredChunk[]` via JOIN to `chunks` + `documents` tables.

#### Files to edit

```
src/retrievers/vector-retriever.ts — (NEW) createVectorRetriever factory; SQL composition; row → ScoredChunk mapping
tests/integration/retrievers/vector-retriever.test.ts — (NEW) 12 integration scenarios per Coverage Matrix
tests/integration/retrievers/fixtures/seed-corpus.json — (NEW) 10 facts with metadata + expected_query field (consumed by T4.1 dogfood gate too)
```

#### Deep file dependency analysis

- New module imports: `Pool` from `pg`, `Embedder` from `../embedders/types.js`, `RetrieveParams`/`MetadataFilterSchema` from `../core/retrieval/`, `ScoredChunk`/`ScoredChunkSchema` from `../core/chunk/scored-chunk.js`, `composeFilter` from `./_internal/filter-composer.js`, `pgvector` from `'pgvector'`.
- Test consumers: R0.3 helpers (`getPool`, `setupCleanDb`, `makeCollectionRow`/`makeDocumentRow`/`makeChunkRow`/`makeEmbeddingRow`), `createStubEmbedder` from R1.3 `@usetheo/rag/embedders`.

#### Deep Dive

```ts
// Composition (EC-3 + EC-4 + EC-6 + EC-10 absorbed):
// 0. EC-4: throw RetrieverError NOT IMPLEMENTED if rerank=true OR max_chunks_per_document !== undefined OR recency_bias=true (mirror strategy=keyword/hybrid throw)
// 1. Validate params.strategy === 'vector'; else throw RetrieverError
// 2. Embed query: const vec = await embedder.embed(params.query)
// 3. EC-3: dim guard — if (vec.length !== EMBEDDINGS_DIM_1536) throw RetrieverError with {expected: 1536, actual: vec.length}
// 4. Compose filter: const { where, params: filterParams } = composeFilter(params.filter, 2)  // $1 = vector
// 5. Add collection scope if params.collection: append "AND c.collection_id = $N" with param
// 6. SQL (EC-10 tie-breaker added):
//    SELECT
//      c.id, c.text, c.index, c.metadata, c.document_id,
//      d.name AS document_name, d.metadata AS document_metadata,
//      1 - (e.vector <=> $1::vector) AS score
//    FROM embeddings e
//      JOIN chunks c ON c.id = e.chunk_id
//      JOIN documents d ON d.id = c.document_id
//    [WHERE composed]
//    ORDER BY e.vector <=> $1::vector ASC, c.id ASC   -- EC-10: tie-breaker by chunk id for test stability
//    LIMIT $top_k_param
// 7. EC-6: map rows via ScoredChunkSchema.safeParse(row);
//    if (!result.success) throw new RetrieverError('row failed ScoredChunkSchema', result.error, {row_id: row.id})
// 8. Return validated array
```

Constants:

```ts
const EMBEDDINGS_DIM_1536 = 1536;  // EC-3 — must match R0.2 schema vector(1536)
```

#### TDD

(Per Coverage Matrix #1-#12 in `## Integration Tests § Integration scenarios coverage matrix`)

```
RED:     vector_retriever_top_k_ordering() — corpus 5 chunks; top_k=3 returns 3 ordered by score desc
RED:     vector_retriever_top_k_zero_returns_empty()
RED:     vector_retriever_filter_eq_string()
RED:     vector_retriever_filter_in_array()
RED:     vector_retriever_filter_gt_numeric()
RED:     vector_retriever_filter_and_composition()
RED:     vector_retriever_filter_or_composition()
RED:     vector_retriever_score_normalization_1_minus_cosine()
RED:     vector_retriever_throws_on_strategy_keyword() — assert RetrieverError with {strategy: 'keyword', supported: ['vector']}
RED:     vector_retriever_throws_on_strategy_hybrid() — same
RED:     vector_retriever_throws_on_rerank_true() — EC-4: assert RetrieverError with {feature: 'rerank', supported: false, defer_to: 'R2.2'}
RED:     vector_retriever_throws_on_max_chunks_per_document_set() — EC-4: assert RetrieverError {feature: 'max_chunks_per_document', defer_to: 'R2.2'}
RED:     vector_retriever_throws_on_recency_bias_true() — EC-4: assert RetrieverError {feature: 'recency_bias', defer_to: 'R2.x'}
RED:     vector_retriever_throws_RetrieverError_on_dim_mismatch() — EC-3: mock embedder returns 384-dim; assert RetrieverError with {expected: 1536, actual: 384}
RED:     vector_retriever_throws_RetrieverError_on_malformed_row() — EC-6: mock pool returning row with document_name: null; assert RetrieverError wrapping ZodError (NOT raw ZodError leak)
RED:     vector_retriever_tie_breaker_deterministic_order() — EC-10: 2 chunks with identical vectors; assert returned order is `c.id ASC` (deterministic)
RED:     vector_retriever_cross_collection_isolation() — opts.collection = 'X'; chunks in collection Y not returned
RED:     vector_retriever_injection_safe_filter_value() — value with `'; DROP TABLE--`; assert no SQL error + no rows
RED:     vector_retriever_injection_safe_filter_key() — EC-2 cross-ref: key with `'; DROP TABLE--` parameterized; assert no SQL error + no rows
RED:     vector_retriever_returns_scored_chunk_shape() — assert ScoredChunkSchema.safeParse() succeeds on each result
GREEN:   Implement factory + SQL composition + row mapping.
REFACTOR: None expected.
VERIFY:  npm run test:integration -- tests/integration/retrievers/
```

#### Acceptance Criteria

- [ ] All 12 RED tests pass.
- [ ] Output validated against `ScoredChunkSchema` (Zod runtime check).
- [ ] grep `vector <=>` in `src/retrievers/vector-retriever.ts` returns ≥ 1 (cosine operator presence).
- [ ] grep `\$\d+` in SQL composition site shows parameterized statements only.
- [ ] File size ≤ 300 LoC.
- [ ] Pass: lint, typecheck, coverage ≥ 90%.

#### DoD

- [ ] Tests green; injection-safety asserted.

---

## Phase 3: Wiring + subpath export (T3)

### T3.1 — Barrel `src/retrievers/index.ts` + subpath export

#### Files to edit

```
src/retrievers/index.ts — (NEW) export createVectorRetriever + Retriever + VectorRetrieverOptions + RetrieverError + composeFilter (advanced)
package.json — Add subpath:
                "./retrievers": { "types": "./src/retrievers/index.ts", "default": "./src/retrievers/index.ts" }
src/retrievers/__tests__/index.test.ts — (NEW) Sanity barrel test (resolves via @usetheo/rag/retrievers)
```

#### TDD

```
RED:     subpath_resolves_factory_and_types() — import `createVectorRetriever`, `Retriever`, `RetrieverError` from `@usetheo/rag/retrievers`
RED:     subpath_resolves_advanced_composer() — import `composeFilter` from same subpath
GREEN:   Add subpath + barrel.
REFACTOR: None.
VERIFY:  npm test && npm run typecheck
```

#### Acceptance Criteria

- [ ] `package.json#exports['./retrievers']` present.
- [ ] Barrel exports factory + types + error + composer.
- [ ] Pass: typecheck (subpath resolution).

#### DoD

- [ ] Subpath resolvable.

---

## Phase 4: Dogfood gate + Final Integration Validation (T4)

### T4.1 — Seed corpus + fixture meta-test + dogfood script + gate test

#### Objective

Implement slice-level Goal SMART gate per EC-1 absorbed redesign. `scripts/dogfood-retrieval.sh` runs `tests/integration/retrievers/dogfood-gate.test.ts --reporter=json`; jq extracts pass/fail per named scenario; writes evidence JSON. Seed corpus: 10 distinct facts with metadata + `expected_query` field (openai semantic path only).

**EC-1 redesigned semantics:**
- **Stub identity gate (deterministic):** for each fact, `retrieve({query: fact})` returns the source chunk as top-1 with `score === 1.0` EXACT. This proves the SQL composition + factory wiring + ScoredChunk row-mapping path WITHOUT relying on semantic embeddings. The stub embedder is SHA-256-seeded — distinct texts produce near-orthogonal vectors, so cosine between `fact` and `expected_query` ≈ 0; the original "score >= 0.7 between fact and expected_query" was UNATTAINABLE for stub.
- **OpenAI semantic gate (gated, secondary observable):** when `OPENAI_API_KEY` present, for each fact, `retrieve({query: expected_query})` returns the source chunk as top-1 with `score >= 0.7` (semantic recall — distinct query vs fact text).
- Aggregate metric `retrieval_top1_identity_recall == 1` IFF all 10 stub identity assertions pass.

#### Files to edit

```
scripts/dogfood-retrieval.sh — (NEW) Mirrors R1.3 dogfood-embeddings.sh script pattern
tests/integration/retrievers/dogfood-gate.test.ts — (NEW) 10 seed queries (one per fact); each asserts top-1 chunk_id match + score >= 0.7; aggregate metric
tests/integration/retrievers/fixtures.test.ts — (NEW) EC meta-test: 10 distinct facts + each has expected_query field
tests/integration/retrievers/fixtures/seed-corpus.json — (already added in T2.1; CONSUMED here)
.claude/knowledge-base/dogfood/evidence/.gitkeep — (already exists from R1.1+R1.2+R1.3)
```

#### Deep Dive — seed-corpus.json shape

```json
[
  {
    "fact": "The Eiffel Tower was completed in 1889.",
    "metadata": { "topic": "history", "century": 19 },
    "expected_query": "When was the Eiffel Tower built?"
  },
  ...
]
```

10 entries total. Stub embedder cosine similarity between `fact` and `expected_query` should be ≥ 0.7 (verified via R1.3 stub-embedder semantic-noise floor; if any pair fails, the corpus needs tuning — surface via fixtures meta-test).

#### Tasks

1. Write seed-corpus.json with 10 entries.
2. Write `fixtures.test.ts` asserting 10 distinct + each has expected_query.
3. Write `dogfood-gate.test.ts`: for each entry, build (chunk row with fact text, embedding via stubEmbed(fact), expected_query); run `retrieve({query: expected_query})`; assert top-1 chunk_id matches + score ≥ 0.7.
4. Write bash script: vitest json reporter; jq for aggregate.

#### TDD

```
RED:     seed_corpus_has_10_distinct_facts() — meta-test in fixtures.test.ts; each entry has `fact` + `metadata` + `expected_query` fields
RED:     dogfood_stub_top1_identity_recall() — EC-1: each of 10 facts; `retrieve({query: fact})` returns expected chunk top-1 with score === 1.0 EXACT (stub deterministic identity path)
RED:     dogfood_stub_pairwise_distinct_results() — 10 distinct facts → 10 distinct top-1 chunk_ids (no collisions; meta-protective for fixture defects)
RED:     dogfood_openai_top1_semantic_recall_above_threshold_gated() — EC-1: gated by OPENAI_API_KEY; `retrieve({query: expected_query})` (distinct from `fact`) returns expected chunk top-1 with score >= 0.7
GREEN:   Implement corpus + tests.
REFACTOR: None expected — identity path is mathematically guaranteed (cosine_self_similarity == 1.0).
VERIFY:  bash scripts/dogfood-retrieval.sh
```

#### Acceptance Criteria

- [ ] Bash script exits 0; valid JSON evidence at declared path.
- [ ] All 10 stub queries pass unconditionally.
- [ ] OpenAI gated scenarios pass when key present; skipped + reported gracefully when absent.
- [ ] `retrieval_top1_recall_above_threshold == 1` per Goal SMART.

#### DoD

- [ ] Script + tests green; evidence file at declared path.

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | CLAUDE.md R1.4 gate `top-1 + score >= 0.7` | T4.1 | Dogfood test + script for 10 seed queries |
| 2 | Blueprint D1 — `Retriever` interface + factory | T1.1, T2.1 | Interface in types.ts + factory |
| 3 | Blueprint D2 — PRE-FILTER strategy | T1.2, T2.1 | composeFilter helper + single SQL pass |
| 4 | Blueprint D3 — cosine-only default | T2.1 | `vector <=> $1::vector`; no metric configurability in v1 |
| 5 | Blueprint D4 — ADOPT `pgvector` npm + REJECT @langchain wrapper | T0.6 | npm install + consume `pgvector.toSql` |
| 6 | Blueprint D5 — direct-DB test discipline | T2.1, T4.1 | setupCleanDb pattern; R0.3 helpers reused |
| 7 | R0.1 `RetrieveParamsSchema` contract honored | T2.1 | strategy enum validation; top_k 0-100; filter via composer |
| 8 | R0.1 `MetadataFilterSchema` $eq/$ne/$gt/$gte/$lt/$lte/$in/$nin/$and/$or | T1.2 | All 10 operators handled in composer |
| 9 | R0.1 `ScoredChunkSchema` output shape | T2.1 | Zod parse on each row; JOIN with documents for document_name + document_metadata |
| 10 | R0.2 schema `embeddings.vector(1536)` + HNSW cosine index | T2.1 | Consumes existing index; no schema changes |
| 11 | R1.3 `Embedder` interface for query embedding | T2.1 | DI via VectorRetrieverOptions.embedder |
| 12 | Inquebrável Rule 8 (fail-fast) | T1.1, T2.1 | RetrieverError typed; strategy=keyword/hybrid throws; invalid filter via Zod |
| 13 | Inquebrável Rule 9 (Não Reinvente) | T0.6, T1.2 | pgvector npm adopted; composeFilter mirrors r2r apply_filters |
| 14 | Inquebrável Rule 11 (YAGNI) | T2.1 + ADR D3 (cross-ref) | T2.1 throws RetrieverError on strategy=keyword/hybrid (YAGNI — defer to R2.1/R2.2); no metric configurability surfaced in v1; no post-filter fallback. ADR D3 captures rationale. |
| 15 | Inquebrável Rule 13.5 (DIP) | T1.1, T2.1 | Pool + Embedder injected; Retriever interface |
| 16 | Contracts + integration tests golden rule | T1.1, T1.2, T2.1, T3.1, T4.1 | `## Integration Tests` section built across all phases |
| 17 | R1.3 review F-arch-4 absorption | T0.1 | truncateToLimit cap 32 → 8 |
| 18 | R1.3 review F-tests-1 absorption | T0.2 | env restore in T3.2 afterEach |
| 19 | R1.3 review F-arch-6 + F-wire-1 absorption | T0.3 | openai-tables promoted; MODEL_TO_TOKENIZER consumed |
| 20 | R1.3 review F-dom-3 absorption | T0.4 | defensive length-mismatch throw |
| 21 | R1.3 review F-core-1 absorption | T0.5 | CLAUDE.md @xenova legacy marker |
| 22 | R1.3 review F-arch-1 — DEFER to R1.5 | (ADR D6; documented in plan summary) | DEFERRED per ADR D6 |
| 23 | R1.3 review F-tests-2 + F-tests-3 — DEFER to R1.4.x | (ADR D6) | DEFERRED per ADR D6 |
| 24 | R1.3 review F-arch-7 — DEFER to project-level architecture ADR | (ADR D6) | DEFERRED |
| 25 | Blueprint Q8 PARTIAL ADOPT Drizzle typed vector — DEFER R1.4.x | (Blueprint Recommendation #5) | DEFERRED to R1.4.x follow-up |
| 26 | Backward compat — R0.3 stub-embedder.ts helper unchanged | T2.1 (consumes); T0.6 (R0.2 schema swap is transparent) | Existing factories.ts + retrieval.test.ts work unchanged |
| 27 | Subpath `@usetheo/rag/retrievers` per established pattern | T3.1 | Mirror R1.1/R1.2/R1.3 |
| 28 | Vector encoder injection-safety (parameterized SQL) | T1.2 + T2.1 | grep verification + injection test |
| 29 | Dogfood evidence at declared path | T4.1 | scripts/dogfood-retrieval.sh writes evidence/r1-4-retrievers.json |
| 30 | EC-1 dogfood gate redesign — stub identity vs openai semantic | T4.1 (TDD `dogfood_stub_top1_identity_recall` + `dogfood_openai_top1_semantic_recall_above_threshold_gated`) | Stub uses `query === fact`; openai uses `expected_query` ≠ `fact` |
| 31 | EC-2 metadata key parameterization via `metadata->>$N::text` | T1.2 (TDD `composeFilter_injection_safe_key` + `composeFilter_key_with_special_chars_compiles`) | Prevents SQL injection via key name |
| 32 | EC-3 vector dimension mismatch typed guard | T2.1 (TDD `vector_retriever_throws_RetrieverError_on_dim_mismatch`) | `EMBEDDINGS_DIM_1536` constant + guard |
| 33 | EC-4 rerank/max_chunks/recency_bias NOT IMPLEMENTED throw | T2.1 (TDDs `vector_retriever_throws_on_{rerank_true,max_chunks_per_document_set,recency_bias_true}`) | Honest mirror semantics |
| 34 | EC-5 NULLIF wrapper on numeric cast | T1.2 (TDD `composeFilter_numeric_nullif_empty_string`) | Defensive composition vs raw pg cast error |
| 35 | EC-6 safeParse + RetrieverError wrap of ZodError | T2.1 (TDD `vector_retriever_throws_RetrieverError_on_malformed_row`) | Domain-error contract honored |
| 36 | EC-7 MODEL_TO_TOKENIZER type-narrowing | T0.3 (TDD `MODEL_TO_TOKENIZER_narrows_to_TiktokenEncoding`) | `satisfies Record<OpenAIEmbeddingModel, TiktokenEncoding>` refined |
| 37 | EC-8 pgvector.toSql exact format compat | T0.6 (TDD `pgvector_imports_and_toSql_works` + `pgvector_toSql_handles_floats`) | `'[1,2,3]'` exact (no spaces, no float coercion) |
| 38 | EC-9 composer depth-cap 8 defensive guard | T1.2 (TDD `composeFilter_throws_on_depth_exceeding_8`) | Prevents stack overflow from caller bypassing Zod |
| 39 | EC-10 tie-breaker `ORDER BY ..., c.id ASC` | T2.1 (TDD `vector_retriever_tie_breaker_deterministic_order`) | Deterministic order on identical vectors |

**Coverage: 39/39 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases (T0-T4) completed
- [ ] All tests passing — `npm test` green + `npm run test:integration` green
- [ ] Zero TypeScript errors — `npm run typecheck`
- [ ] Zero lint warnings — `npm run lint`
- [ ] File-size budget respected (≤ 500 LoC per file per `.claude/rules/architecture.md § Module hygiene` fallback; this plan's largest file is `vector-retriever.ts` budgeted ≤ 300 LoC)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Inquebrável Rule 6): Added (`@usetheo/rag/retrievers` + `createVectorRetriever` + `Retriever` interface + `RetrieverError` + composeFilter); Changed (R1.3 review caveats absorbed in T0 — F-arch-4 + F-arch-6 + F-wire-1 + F-tests-1 + F-dom-3 + F-core-1); Added (`pgvector ^0.2.x` dep)
- [ ] Backward compatibility preserved: existing `tests/integration/retrieval/retrieval.test.ts` consumers work unchanged (vectorToSql swap is transparent)
- [ ] Dogfood gate green: `bash scripts/dogfood-retrieval.sh` → `retrieval_top1_recall_above_threshold == 1` evidence written
- [ ] Subpath `@usetheo/rag/retrievers` resolvable (sanity test in T3.1)
- [ ] `## Integration Tests` section in this plan complies with contracts-and-integration-tests-golden-rule.md
- [ ] Plan archived to `.claude/knowledge-base/plans/completed/` after `/review` returns READY_TO_MERGE + PR mergeada + tag `v0.0.0-rc.4`

---

## Final Phase: Integration Validation

Per cycle-implement.md anti-pattern enforcement + Global DoD:

1. `npm test` → contract suite green (expect 178 baseline + ~25 new from T0.* + T1.* + T2.* + T3.* tests)
2. `npm run test:integration` → integration suite green (expect 111 baseline + ~30 new integration tests; ~51 skipped env-gated unchanged)
3. `npm run lint` → 0 errors, 0 warnings
4. `npm run typecheck` → 0 type errors
5. `bash scripts/dogfood-retrieval.sh` → metric = 1; evidence file produced
6. Manual smoke: `import { createVectorRetriever } from '@usetheo/rag/retrievers'` works in a sample consumer (verified by T3.1 sanity test)

If ANY of the 6 gates fail, the plan failed. No exceptions.
