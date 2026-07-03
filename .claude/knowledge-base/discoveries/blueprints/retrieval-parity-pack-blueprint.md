# Blueprint: Retrieval Parity Pack — recency_bias, max_chunks_per_document, chunk_content_type

**Discover-confidence verdict:** SHIPPABLE (weighted_avg 97.8, no hard caps triggered — 2026-07-03)
**Source plan:** `.claude/knowledge-base/discoveries/plans/retrieval-parity-pack-plan.md`
**Edge-case review:** `.claude/knowledge-base/reviews/retrieval-parity-pack-edge-cases-2026-07-03.md`

## Context

M10 activates two retrieval knobs already declared in `packages/core/src/contract/retrieval/retrieve-params.ts` but fail-fast-rejected in `packages/core/src/domain/retrievers/vector-retriever.ts` (`recency_bias`, `max_chunks_per_document`), and adds a forward-compatible `chunk_content_type` to `packages/core/src/contract/chunk/scored-chunk.ts`. This blueprint locks the algorithm + wiring by reading how the two references that actually implement these techniques do it: **llama-index** (all three) and **r2r** (content-type + a negative confirmation on recency/MMR).

## Objective

Give M10 a cited decision for: (1) the recency decay formula + knob + timestamp source, (2) whether `max_chunks_per_document` is a simple cap or MMR and where it applies, (3) the field-name/default/storage for `chunk_content_type`.

## Coverage Corner 1 — Integration Tests

### llama-index — deterministic time-decay test (the pattern to mirror)

`references/llama-index/llama-index-core/tests/postprocessor/test_base.py:258-300` — `test_time_weighted_postprocessor()` sets each node's `__last_accessed__` metadata to **fixed** datetimes and asserts the resulting node ordering at **decay extremes** (`time_decay=0.99999` → recency barely matters, order ≈ input; `time_decay` ≈ `2e-12` → recency dominates, newest first). The determinism comes from **fixing the timestamps in the node metadata + a fixed `now`**, never a wall-clock read. This is exactly the shape theo-rag must mirror with an **injected clock** (`rules/testing.md § 6` — "inject a clock/RNG so the test is deterministic").

### llama-index — MMR test

`references/llama-index/llama-index-core/tests/indices/query/test_embedding_utils.py:10-74` — `test_get_top_k_mmr_embeddings()` feeds fixed embeddings + `mmr_threshold` (0.8 vs 0.5) and asserts the selected id ordering changes with the threshold. Deterministic (fixed vectors, no randomness).

### r2r — retrieval integration tests (no recency/MMR/per-doc test exists)

`references/r2r/py/tests/integration/test_retrieval.py:28-99` — `test_search_*` / `test_rag_*` cover search + RAG but contain **no** recency, MMR, or per-document-cap test (negative confirmation for Q2).

## Coverage Corner 2 — Dependencies

### llama-index — zero extra runtime deps for both techniques

`references/llama-index/llama-index-core/llama_index/core/postprocessor/node_recency.py:1-7` imports only stdlib + `numpy`. `references/llama-index/llama-index-core/llama_index/core/indices/query/embedding_utils.py:1-9` imports `heapq`, `math`, `numpy` (stdlib + numpy). `numpy` is a first-order dep in `references/llama-index/llama-index-core/pyproject.toml`. **Conclusion:** the decay + diversity math is pure arithmetic — theo-rag can implement it in TypeScript with **zero new runtime dependencies** (M10 constraint satisfiable; `rules/parsimony-ladder.md` rung 2/5 — no dep needed for `(1-d)**h` and a per-doc counter).

## Coverage Corner 3 — Tools

`references/llama-index/llama-index-core/pyproject.toml:19` — `pytest>=7.2,<10.0`. `references/r2r/py/pyproject.toml:99` — `pytest>=8.2.0,<9.0.0`. Both use pytest; theo-rag mirrors the **deterministic-fixture pattern** (not the tool) under vitest. No special harness is required — the techniques are unit-testable with fixed inputs + an injected clock.

## Coverage Corner 4 — Techniques

### (Q1) Recency / time-decay — llama-index `TimeWeightedPostprocessor`

`references/llama-index/llama-index-core/llama_index/core/postprocessor/node_recency.py`:
- Class subclasses `BaseNodePostprocessor` → applied **AFTER retrieval** (a post-processing step over the candidate `NodeWithScore` list), NOT a SQL-level change.
- Knob: `time_decay: float = Field(default=0.99)` (line 171).
- Metadata key it reads: `last_accessed_key: str = "__last_accessed__"` (line 172).
- Formula (lines 204-205):
  ```python
  hours_passed = (now - last_accessed) / 3600
  time_similarity = (1 - self.time_decay) ** hours_passed
  ```
  then the node's combined score is `score + time_similarity` (recency added to similarity).
- **Caveat (EC-4):** llama-index *writes the access time back* into node metadata at line 222 (`node.metadata[last_accessed_key] = now`) — a mutate-on-read that theo-rag MUST NOT copy. And its timestamp is recency-of-*access*; theo-rag will use recency-of-*ingestion* (`chunks.created_at`).

### (Q2) Diversity / per-document cap — MMR exists, per-doc cap does NOT

`references/llama-index/llama-index-core/llama_index/core/indices/query/embedding_utils.py:101-168` — `get_top_k_mmr_embeddings()`, a query-mode diversity re-ranker: `mmr_threshold` (default 0.5, line 108); score = `threshold * embed_similarity - (1 - threshold) * overlap_with_recent` (lines 156-161) — trades similarity for novelty against already-selected results. `VectorStoreQueryMode.MMR = "mmr"` (`.../vector_stores/types.py:60`). It operates over the candidate set BEFORE final top_k truncation.
- **A per-document cap / `max_chunks_per_document` is NOT FOUND** in llama-index or r2r (grep across both returned nothing). MMR is *soft* diversity (penalize similar chunks); a hard per-document cap is a *different, simpler* guarantee. **Conclusion (D2):** theo-rag's `max_chunks_per_document` is a **theo-rag-original simple cap**, not a ported algorithm — implement as a deterministic "keep at most N highest-scored chunks per `document_id`, preserving score order," applied BEFORE `top_k` truncation and BEFORE rerank.

### (Q3) Content-type modeling — llama-index (two models) vs r2r

- **llama-index (a):** `ObjectType` enum (`schema.py:227-232` — `TEXT / IMAGE / INDEX / DOCUMENT / MULTIMODAL`) — a **node-class** discriminator via `get_type()`.
- **llama-index (b):** `mimetype: str = Field(default="text/plain")` on `TextNode` (`schema.py:779-780`) — a **MIME string**; `ImageNode(TextNode)` (`schema.py:852-864`) carries an `image_mimetype`.
- **r2r:** `DocumentType(str, Enum)` (`references/r2r/py/shared/abstractions/document.py:18-93`) with a `document_type: DocumentType` field on `Document` (line 99) — a **document-level** file-type enum (PDF/CSV/PNG/…), NOT a chunk-level content discriminator.
- **Disambiguation (EC-2):** these are three different models. The one that maps to theo-rag's need (a per-*chunk* content discriminator that defaults to text and will later hold `image/table/audio`) is closest to llama-index's **`mimetype` string on the node** simplified to a short token — NOT r2r's document-level file-type enum, and NOT llama-index's node-class `ObjectType`.

## Cross-cutting Comparison

| Technique | llama-index | r2r | anythingllm | theo-rag decision |
|---|---|---|---|---|
| Recency decay | `TimeWeightedPostprocessor`, `(1-decay)**hours`, post-retrieval, `__last_accessed__` | NOT FOUND | NOT FOUND | Port the FORMULA; source = `created_at`; post-retrieval; NO mutate-on-read |
| Per-doc cap | NOT FOUND (only MMR soft-diversity) | NOT FOUND | NOT FOUND | theo-rag-original hard cap, applied before top_k/rerank |
| Content-type | `mimetype` string (default `text/plain`) + `ObjectType` enum | `document_type` enum (file type) | NOT FOUND | short string token, default `"text"`, chunk-level (mimetype-style) |
| Extra deps | numpy only | numpy only | — | zero (pure TS arithmetic) |
| Test style | fixed metadata + fixed `now` | — | — | injected clock + fixed fixtures (vitest) |

## ADRs

### D1 — Recency: port llama-index's exponential decay, keyed on `created_at`, additive, no mutate-on-read

**Decision:** `recency_bias=true` re-weights each chunk's score post-retrieval as `final = score + (1 - decay) ** hoursSince(created_at)` with a documented, bounded `decay` (default chosen so the recency term ∈ [0,1] and a same-age corpus is unaffected). Timestamp source is `chunks.created_at` (ingestion), NOT llama-index's `__last_accessed__`. theo-rag NEVER writes timestamps back on read.
**Rationale:** the formula is proven + dep-free (Q1/Q5); `created_at` is the honest "freshness" signal for a corpus (llama-index's access-time is an app concern we don't own — SRP); additive keeps `recency_bias=false` byte-identical to today (mitigates the "distorts relevance" risk). Alternatives: SQL-level `ORDER BY` blend (rejected — couples scoring to the driver, harder to unit-test with an injected clock, `rules/architecture.md` DIP); mutate-on-read (rejected — side effect on a read path).
**Consequences:** `build-retrieve-sql` must additionally SELECT `c.created_at`; a pure `applyRecencyBias(chunks, now, decay)` function is unit-tested with a fixed `now`.

### D2 — `max_chunks_per_document` is a theo-rag-original hard cap, applied before top_k + rerank

**Decision:** cap = keep at most N highest-scored chunks per `document_id`, preserving score order, applied BEFORE `top_k` truncation and BEFORE reranking.
**Rationale:** no reference has a per-doc cap (Q2 negative); MMR is soft diversity, a different guarantee, and heavier (needs pairwise similarity) — YAGNI (`rules/parsimony-ladder.md`). A deterministic cap is trivially testable and gives the exact "no document dominates" guarantee Ragie's knob promises. Alternatives: port MMR (rejected — over-engineered for the stated need, adds numpy-style vector math); SQL window function `ROW_NUMBER() OVER (PARTITION BY document_id)` (viable, but a post-retrieval cap keeps the retriever SQL simple + is where rerank already lives — the plan/impl may still choose SQL if it measures better; documented as an acceptable equivalent).
**Consequences:** application order (cap → top_k → rerank) MUST be documented + asserted by a test.

### D3 — `chunk_content_type` is a short string token, default `"text"`, sourced from chunk metadata (no migration yet)

**Decision:** add `content_type: string` to `ScoredChunkSchema` with default `"text"`; source it from `chunk.metadata.content_type` if present, else `"text"`. NO DB column, NO enum until a concrete second value exists (M13/M14 multimodal own `audio`/`image`/`table`/`video`).
**Rationale:** llama-index proves a MIME/type-on-the-node model (Q3); but the corpus is text-only today, so a column + enum + backfill migration is YAGNI (`rules/parsimony-ladder.md` rung 1/6). A response field defaulting to `"text"`, sourced from the existing `jsonb metadata`, is the cheapest seam: multimodal milestones only *populate* `metadata.content_type`, never *reshape the response contract* (no breaking change later). Alternatives: `chunks.content_type` column now (rejected — migration + backfill for a single value); r2r-style document-level enum (rejected — wrong granularity, it's a file-type not a chunk content discriminator).
**Consequences:** `ScoredChunkSchema` gains `content_type: z.string().default('text')`; the SQL/serializer reads `metadata->>'content_type'` with a `'text'` fallback; SDK + OpenAPI reflect the new response field.

## Recommendations for the project

1. Implement `recency_bias` as a pure post-retrieval `applyRecencyBias(chunks, now, decay)` (D1); remove the fail-fast; SELECT `created_at`; wire on `/v1/retrievals` + `/v1/answers` + SDK + OpenAPI + analytics.
2. Implement `max_chunks_per_document` as a deterministic per-doc cap before top_k/rerank (D2); remove the fail-fast; document + test the order.
3. Add `chunk_content_type` as `content_type` string default `"text"` on the response chunk, metadata-sourced, no migration (D3).
4. Mirror llama-index's deterministic test shape with an **injected clock** (Q4) — RED tests against the previously-rejected inputs BEFORE removing the fail-fast (edge-case EC guard).
5. Add a parity test asserting HTTP knob-set == library `RetrieveParams` knob-set (M4 precedent).

## Blocked questions (if any)

None — all 6 research questions answered with verified citations.

## Halt-loop progress (audit trail)

- Q1 done — `node_recency.py:171,172,204-205,222` (formula + knob + mutate-on-read caveat).
- Q2 done — `embedding_utils.py:101-168` MMR; per-doc cap NOT FOUND (negative confirmed across llama-index + r2r).
- Q3 done — `schema.py:227-232,779-780,852-864` (llama-index); `r2r/.../document.py:18-99` (r2r).
- Q4 done — `test_base.py:258-300`, `test_embedding_utils.py:10-74`.
- Q5 done — imports + `pyproject.toml` numpy-only.
- Q6 done — `pyproject.toml:19` (llama-index), `:99` (r2r) pytest.

## Related

- Plan: `.claude/knowledge-base/plans/retrieval-parity-pack-plan.md` (to be produced by `/to-plan` for M10)
- Competitive source: `.claude/knowledge-base/competitive/ragie-analysis-2026-07-03.md`
- Precedent blueprints: `filter-parity-sql-blueprint.md` (M4 parity pattern), `r4-api-reranking-blueprint.md` (rerank wiring)
- Rules: `rules/testing.md` (deterministic tests), `rules/architecture.md` (DIP), `rules/parsimony-ladder.md` (YAGNI/zero-dep)
