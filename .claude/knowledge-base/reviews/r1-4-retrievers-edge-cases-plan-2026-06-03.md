# Edge Case Review — r1-4-retrievers-plan v1.0

Data: 2026-06-03
Plano analisado: `.claude/knowledge-base/plans/r1-4-retrievers-plan.md` v1.0
Tasks analisadas: 11 (T0.1, T0.2, T0.3, T0.4, T0.5, T0.6, T1.1, T1.2, T2.1, T3.1, T4.1)
Edge cases encontrados: 14 (MUST FIX: 6, SHOULD TEST: 4, DOCUMENT: 4)

## MUST FIX

### EC-1: T4.1 — Stub embedder CANNOT produce `score >= 0.7` between distinct texts; dogfood gate as designed is unattainable

- **Task afetada:** T4.1 (Dogfood gate + seed corpus)
- **Família:** State / semantic correctness of Goal SMART metric
- **Cenário:** Plan Goal: "for each of 10 seed queries pointing to known facts, `retrieve(query)` returns the expected chunk as top-1 with cosine `score >= 0.7`". Plan T4.1 uses `stubEmbed` (R0.3 SHA-256-seeded helper) UNCONDITIONALLY for determinism. But the stub embedder is **semantically meaningless** — same input → same vector; DIFFERENT inputs → near-orthogonal vectors. `stubEmbed("Aristotle was Greek")` and `stubEmbed("Who was Greek?")` produce vectors with cosine similarity near 0, not ≥ 0.7. The R1.3 dogfood gate proved DETERMINISM (`cosine(embed(x), embed(x)) == 1.0`) and SEPARATION (`pairwise_max < 0.95`) — both EXPECTING low similarity between distinct inputs. The R1.4 design contradicts this property.
- **Impacto:** Dogfood gate value = 0 unconditionally; CI fails on the slice gate; cannot ship R1.4 with current Goal SMART definition.
- **Fix sugerido:** Redefine the gate to be SQL-path-correctness, NOT semantic recall, when using stub: change T4.1 RED to `query === fact` (identity query) so `cosine(embed(fact), embed(fact)) === 1.0` exact, asserting `results[0].chunk_id === expected_chunk_id AND results[0].score === 1.0`. The openai gate (still env-gated, secondary observable) retains the semantic `score >= 0.7` between distinct `fact` and `expected_query`. Update Goal SMART text: "for each of 10 seed FACTS, `retrieve({query: fact})` returns the same chunk as top-1 with `score === 1.0` (stub determinism path); openai augmentation when key present uses distinct `expected_query` per fact with `score >= 0.7`." Also update dogfood-gate.test.ts named scenarios accordingly.

### EC-2: T1.2 — SQL composer interpolates `metadata->>'<key>'` directly; metadata key with single-quote breaks SQL OR enables injection

- **Task afetada:** T1.2 (filter composer)
- **Família:** Format / security
- **Cenário:** Plan T1.2 Deep Dive shows `metadata->>'k' = $N` — the metadata KEY (`k`) is string-interpolated into the SQL string. If caller passes a filter `{"dept'; DROP TABLE chunks --": "x"}`, the composed SQL becomes `metadata->>'dept'; DROP TABLE chunks --' = $1` — SQL injection via key name. Even non-malicious keys with single-quote (e.g., `"O'Reilly"` as a metadata field) break syntax.
- **Impacto:** SECURITY: SQL injection vector through metadata key name. CORRECTNESS: keys with `'` break composition. The R0.1 `MetadataFilterSchema` validates VALUES but does NOT restrict key syntax (just rejects keys starting with `$` other than `$and`/`$or`).
- **Fix sugerido:** T1.2 Deep Dive: parameterize the key via `metadata ->> $N` where `$N` is a text parameter holding the key — PostgreSQL `->>` accepts text RHS at runtime. Concretely: `composeFilter({dept: 'sales'}, 1)` → `{where: "metadata->>$1 = $2", params: ['dept', 'sales']}`. ALTERNATIVE: validate keys via regex `^[a-zA-Z_][a-zA-Z0-9_]*$` and throw RetrieverError on rejected key (more restrictive but simpler). Add RED test `composeFilter_rejects_key_with_special_chars` OR `composeFilter_parameterizes_key`.

### EC-3: T2.1 — Vector dimension mismatch between embedder output and schema `vector(1536)`; raw PG error leaks

- **Task afetada:** T2.1 (createVectorRetriever)
- **Família:** Format / type mismatch
- **Cenário:** R0.2 schema is `vector(1536)`. R1.3 `createStubEmbedder({dimensions: 384})` produces 384-dim vectors. R1.3 `createOpenAIEmbedder({model: 'text-embedding-3-large', dimensions: 256})` produces 256-dim. If caller injects a non-1536 embedder, `pool.query(SQL, [pgvector.toSql(vec), ...])` causes PostgreSQL to raise `ERROR: expected 1536 dimensions, not 384` — a raw `DatabaseError` leak (untyped).
- **Impacto:** Caller receives raw `pg` error instead of `RetrieverError`. Violates Inquebrável Rule 8 (fail-fast with typed domain error).
- **Fix sugerido:** T2.1 Deep Dive: add dimension constant + guard at construct time. `const EMBEDDINGS_DIM = 1536; if (vec.length !== EMBEDDINGS_DIM) throw new RetrieverError('embedder dimension does not match schema', null, {expected: EMBEDDINGS_DIM, actual: vec.length});` after `await embedder.embed(query)` and before SQL. Add TDD `vector_retriever_throws_RetrieverError_on_dim_mismatch` (mock embedder returns 384-dim).

### EC-4: T2.1 — `rerank=true`, `max_chunks_per_document`, `recency_bias=true` not addressed; silent ignore vs explicit RetrieverError

- **Task afetada:** T2.1 (createVectorRetriever)
- **Família:** Input / API contract
- **Cenário:** R0.1 `RetrieveParamsSchema` accepts `rerank: boolean` (default false), `max_chunks_per_document: number?`, `recency_bias: boolean` (default false). Plan T2.1 ADDR only `strategy` validation (throws on keyword/hybrid). The other three are silently accepted but NOT honored. Caller sets `rerank: true` expecting reranking → none happens → silent failure of expectations.
- **Impacto:** Mirror semantics violation. Per Inquebrável Rule 8 (fail-fast) the system should not silently accept params it cannot honor. R2.1/R2.2 will introduce these features; until then a NOT IMPLEMENTED error is more honest.
- **Fix sugerido:** T2.1: explicitly throw `RetrieverError` when caller passes `rerank=true` OR `max_chunks_per_document !== undefined` OR `recency_bias=true`, with context `{feature: 'rerank', supported: false, defer_to: 'R2.2'}` (or analogous). Add 3 RED tests `vector_retriever_throws_on_{rerank_true,max_chunks_per_document_set,recency_bias_true}`. Update Coverage Matrix #9 row to extend to all 4 NOT IMPLEMENTED knobs.

### EC-5: T1.2 — `$gt`/`$gte`/`$lt`/`$lte` cast `(metadata->>'k')::numeric` raises raw PG error on non-numeric data

- **Task afetada:** T1.2 (filter composer)
- **Família:** Format / type mismatch
- **Cenário:** Plan T1.2 Deep Dive: `$gt/$gte/$lt/$lte`: numeric — `(metadata->>'k')::numeric > $N` etc. If `metadata.score` was inserted as a string `"abc"` (Zod `MetadataValueSchema` accepts string|number|boolean|null), the cast `::numeric` fails at query time → raw `DatabaseError`. R0.1 contract has no per-field type enforcement; caller may have mixed-type metadata.
- **Impacto:** Raw `pg` error leaks (Inquebrável Rule 8 violation). Test environment: filter `{score: {$gt: 0.5}}` against corpus with `metadata.score = "0.7"` (string) fails at SQL level.
- **Fix sugerido:** T1.2 use `NULLIF` cast pattern: `NULLIF(metadata->>'k', '')::numeric > $N` OR wrap with `CASE WHEN metadata->>'k' ~ '^-?\\d+(\\.\\d+)?$' THEN (metadata->>'k')::numeric ELSE NULL END > $N`. Simpler: SHOULD TEST docs caller responsibility AND add explicit `try/catch` around `pool.query` in T2.1 mapping `DatabaseError` → `RetrieverError` with context. Decide direction in T1.2 Deep Dive.

### EC-6: T2.1 — ZodError from `ScoredChunkSchema.parse(row)` leaks raw; should wrap in RetrieverError

- **Task afetada:** T2.1 (createVectorRetriever — row mapping)
- **Família:** Format / type validation
- **Cenário:** Plan T2.1 Acceptance Criteria: "Output validated against `ScoredChunkSchema` (Zod runtime check)". If a DB row has a corrupt `metadata` JSONB (null, wrong type) OR missing `document_name`, `ScoredChunkSchema.parse(row)` raises raw `ZodError`. Caller receives untyped error instead of `RetrieverError`. Mirror EC-3 / Inquebrável Rule 8 violation.
- **Impacto:** Domain-error contract broken; raw Zod leaks.
- **Fix sugerido:** T2.1 Deep Dive: use `ScoredChunkSchema.safeParse(row)` + if `success === false` throw `new RetrieverError('row failed ScoredChunkSchema validation', result.error, {row_id: row.id})`. Add RED test `vector_retriever_throws_RetrieverError_on_malformed_row` (mock pool returning row with `document_name: null`).

## SHOULD TEST

### EC-7: T0.3 — `MODEL_TO_TOKENIZER[model]` return type may not narrow to `TiktokenEncoding` literal union

- **Task afetada:** T0.3 (promote openai-tables + consume MODEL_TO_TOKENIZER)
- **Teste sugerido:** Add a TYPE-LEVEL probe in T0.3 RED: import `TiktokenEncoding` from tiktoken; verify `MODEL_TO_TOKENIZER[model] as TiktokenEncoding` typecheck succeeds without cast OR add explicit cast (`as TiktokenEncoding`) in `createOpenAIEmbedder`. The R1.3 `openai-tables.ts` declares the constant via `as const satisfies Record<OpenAIEmbeddingModel, string>` — the value is `string` literal-narrow, but `createTiktokenTokenizer({encoding?: TiktokenEncoding})` requires the named-encoding union. Fix at table level: change satisfies clause to `Record<OpenAIEmbeddingModel, TiktokenEncoding>` and `import type { TiktokenEncoding } from 'tiktoken'` in openai-tables.ts.

### EC-8: T0.6 — `pgvector.toSql([1,2,3])` exact format compatibility with existing customType

- **Task afetada:** T0.6 (add pgvector npm dep)
- **Teste sugerido:** `pgvector_toSql_returns_compact_array_format()` — assert `pgvector.toSql([1, 2, 3]) === '[1,2,3]'` (no spaces, no surrounding quotes). The existing R0.2 customType `toDriver = (v: number[]) => '[' + v.join(',') + ']'` produces `[1,2,3]`. If pgvector npm produces `[1, 2, 3]` (with spaces) or `[1.0,2.0,3.0]` (float coercion), R0.2 retrieval.test.ts assertions on round-tripped vectors may fail. Add smoke test in T0.6 + adjust `src/vectorstore/schema.ts` `fromDriver` if format differs.

### EC-9: T1.2 — composer depth-cap 8 defensive guard (caller may bypass Zod)

- **Task afetada:** T1.2 (filter composer)
- **Teste sugerido:** `composeFilter_throws_on_depth_exceeding_8()` — feed `{$and: [{$and: [{$and: [{$and: [{$and: [{$and: [{$and: [{$and: [{a: 1}]}]}]}]}]}]}]}]}` (depth 9) and assert `RetrieverError` raised. Plan T1.2 says "depth cap 8 via MetadataFilterSchema validation (caller responsibility)" — but if caller bypasses Zod (passes raw object to `retrieve()` without `RetrieveParamsSchema.parse`), composer recurses unbounded → stack overflow. Defensive composer-level guard mirrors R0.1 `measureDepth` logic.

### EC-10: T2.1 — top-K ties when two chunks have identical cosine distance (order undefined)

- **Task afetada:** T2.1 (createVectorRetriever)
- **Teste sugerido:** `vector_retriever_breaks_ties_by_secondary_key()` — corpus with two chunks A + B having `embed(A) === embed(B)` (impossible with stub but possible if facts coincidentally hash to same vector OR two openai embeddings happen to be identical). PostgreSQL `ORDER BY <=> ASC` then returns them in undefined order, which can cause test flakes. Add tie-breaker `ORDER BY (e.vector <=> $1) ASC, c.id ASC` in T2.1 Deep Dive SQL. Test asserts deterministic order on duplicate-vector input.

## DOCUMENT

### EC-11: T1.2 — Dotted-key paths (`user.email`) NOT supported (Mongo divergence)

- **Risco aceito:** Mongo allows `{"user.email": {$eq: 'x'}}` for nested traversal. LoopScaleRag composer treats keys as flat JSONB-key access (`metadata->>'user.email'` queries the literal key `"user.email"`, not nested). Caller responsibility to flatten metadata at insert time. Add a paragraph to T1.2 Deep Dive documenting this Mongo divergence. R0.1 `MetadataFilterSchema` does not enforce dotted-path rejection at validation; semantic divergence acceptable per YAGNI (Inquebrável Rule 11).

### EC-12: T1.2 — `$in: []` returns no rows (Mongo-spec; not a no-op)

- **Risco aceito:** Mongo `{tier: {$in: []}}` returns no documents (empty IN is impossible). LoopScaleRag composer mirrors: `metadata->>'tier' = ANY(ARRAY[])` matches no row. Caller may expect "no constraint" semantics; document this is Mongo-spec behavior. No fix needed.

### EC-13: T2.1 — Empty / whitespace `params.query` passes Zod min(1) but produces meaningless embedding

- **Risco aceito:** R0.1 `RetrieveParamsSchema` enforces `query: z.string().min(1).max(8192)`. A query of `" "` (single space) passes Zod. Stub embedder returns a deterministic vector; OpenAI returns SOMETHING but meaningless. Top-1 result is undefined. Caller responsibility to validate semantic content. No fix needed; document in T2.1 Deep Dive.

### EC-14: T2.1 — Embedder errors propagate as-is (EmbedderError); pool errors propagate raw

- **Risco aceito:** `await embedder.embed(query)` may throw `EmbedderError`; `await pool.query(...)` may throw `DatabaseError` or pg-driver errors. Plan T2.1 does NOT wrap these. Decision: `EmbedderError` propagates as-is (already typed; caller can pattern-match). `DatabaseError` could wrap in `RetrieverError` for symmetry, but EC-5 above already covers the cast-failure subset; remaining pg errors (connection lost, etc.) propagate raw. Acceptable per Inquebrável Rule 11 (YAGNI — don't wrap errors the caller can already distinguish). Document in T2.1 Deep Dive.

## Resumo

| Task | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------------|----------|-------------|----------|
| T0.1 (truncateToLimit cap) | 0 | 0 | 0 | 0 |
| T0.2 (env restore) | 0 | 0 | 0 | 0 |
| T0.3 (promote openai-tables) | 1 | 0 | 1 (EC-7) | 0 |
| T0.4 (defensive response) | 0 | 0 | 0 | 0 |
| T0.5 (CLAUDE.md edit) | 0 | 0 | 0 | 0 |
| T0.6 (pgvector npm dep) | 1 | 0 | 1 (EC-8) | 0 |
| T1.1 (types) | 0 | 0 | 0 | 0 |
| T1.2 (filter composer) | 5 | 2 (EC-2, EC-5) | 1 (EC-9) | 2 (EC-11, EC-12) |
| T2.1 (createVectorRetriever) | 5 | 3 (EC-3, EC-4, EC-6) | 1 (EC-10) | 2 (EC-13, EC-14) |
| T3.1 (subpath) | 0 | 0 | 0 | 0 |
| T4.1 (dogfood gate) | 1 | 1 (EC-1) | 0 | 0 |

**Veredicto:** PLANO PRECISA DE AJUSTE

### Notas operacionais

- **EC-1 (dogfood gate stub semantic-recall impossibility) é o HIGH-IMPACT MUST FIX** — without redesign, R1.4 cannot ship the declared metric. Mirror pattern: R1.3 stub-embedder dogfood asserted DETERMINISM (cosine_self_similarity == 1.0), NOT semantic recall. R1.4 must follow the same discipline.
- **EC-2 (SQL injection via metadata key) é o SECURITY MUST FIX** — even if no malicious actor, single-quote in metadata key name breaks composition. Parameterize key OR validate via regex.
- **EC-3 + EC-4 + EC-6 são domain-error contract fixes** — all three turn raw library errors (PG / Zod / silent accept) into typed `RetrieverError`. Mirror R1.3 EC-1/EC-3 absorption pattern.
- **EC-5 (numeric cast fails on string data)** is the trickiest — depends whether plan wants to enforce caller data discipline (DOCUMENT) or defensive composition (NULLIF wrapper). Recommend latter for safety.
- **EC-7 + EC-8 (type narrowness + format compat)** are quick checks during implementation; can be one-line test additions in T0.3 and T0.6 respectively.
- **EC-9 (depth-cap defensive guard)** prevents stack-overflow attack via bypassing Zod; cheap to add as composer-level check.
- **EC-10 (tie-breaker)** is test stability; add `c.id ASC` as secondary sort.
- **EC-11..EC-14 are honest documentation items** — fix is a paragraph in Deep Dive, not code change.

Após absorver os 6 MUST FIX (EC-1, EC-2, EC-3, EC-4, EC-5, EC-6) + 4 SHOULD TEST (EC-7, EC-8, EC-9, EC-10) + 4 DOCUMENT inline, bump plan v1.0 → v1.1 e seguir para `/deps-audit r1-4-retrievers` + `/plan-confidence r1-4-retrievers`.
