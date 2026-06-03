# Edge Case Review — r1-3-embedders-plan v1.0

Data: 2026-06-03
Plano analisado: `.claude/knowledge-base/plans/r1-3-embedders-plan.md` v1.0
Tasks analisadas: 12 (T0.1, T0.2, T0.3, T0.4, T1.1, T1.2, T1.3, T2.1, T3.1, T3.2, T4.1, T5.1)
Edge cases encontrados: 9 (MUST FIX: 3, SHOULD TEST: 4, DOCUMENT: 2)

## MUST FIX

### EC-1: T3.1 — `model` parameter runtime validation missing; invalid string causes TypeError
- **Task afetada:** T3.1 (createOpenAIEmbedder scaffold)
- **Família:** Input / Format
- **Cenário:** Plan T3.1 Deep Dive declara `const model = opts.model ?? 'text-embedding-3-small'` then `const allowedDims = MODEL_TO_DIMENSIONS[model]`. TypeScript narrows `model` via `OpenAIEmbeddingModel` union AT COMPILE TIME, mas at RUNTIME a caller pode passar qualquer string (e.g., consumer com `as any` cast, OR JSON config carregado dinamicamente). `MODEL_TO_DIMENSIONS[arbitraryString]` retorna `undefined`. Linha seguinte `allowedDims[allowedDims.length - 1]` throws `TypeError: Cannot read properties of undefined (reading 'length')`. **Não é um EmbedderError tipado** — caller recebe TypeError genérico.
- **Impacto:** Erro genérico em vez de domain error; viola Inquebrável Rule 8 (fail-fast com erro tipado).
- **Fix sugerido:** T3.1 Deep Dive + TDD: adicionar validation antes de `allowedDims` lookup: `if (!(model in MODEL_TO_DIMENSIONS)) throw new EmbedderError('model not supported', null, { model, allowed: Object.keys(MODEL_TO_DIMENSIONS) })`. Adicionar TDD: `openai_embedder_throws_EmbedderError_on_unknown_model() — caller passes 'gpt-4' (incorrect — chat model not embedding); expect EmbedderError, NOT TypeError`.

### EC-2: T1.3 + T3.2 — `MODEL_TO_MAX_INPUT_TOKENS` referenced in T3.2 but NOT declared in T1.3 Files to edit
- **Task afetada:** T1.3 (openai-tables.ts) + T3.2 (truncation impl)
- **Família:** State / inconsistency entre tasks
- **Cenário:** Plan T3.2 Deep Dive: "Note: `MODEL_TO_MAX_INPUT_TOKENS` table added to `_internal/openai-tables.ts` in T1.3 — values per OpenAI docs: text-embedding-3-small/large = 8191; text-embedding-ada-002 = 8191." MAS T1.3 Files to edit + Deep Dives + TDD listam APENAS `MODEL_TO_DIMENSIONS` + `MODEL_TO_TOKENIZER`. Quem implementa T1.3 não terá `MODEL_TO_MAX_INPUT_TOKENS` definido; T3.2 referencia constante inexistente.
- **Impacto:** T3.2 break — tokenizer truncation block references undefined constant → TypeScript compile error OR runtime ReferenceError; T3.2 cannot be implemented sem voltar a T1.3.
- **Fix sugerido:** T1.3 Files to edit + Deep Dives + TDD acrescentar 3ª constante explicit: `MODEL_TO_MAX_INPUT_TOKENS: Record<OpenAIEmbeddingModel, number> = { 'text-embedding-3-small': 8191, 'text-embedding-3-large': 8191 }`. Adicionar TDD: `max_input_tokens_table_matches_openai_docs()`.

### EC-3: T2.1 — `dimensions` validation incomplete (NaN passes the guard)
- **Task afetada:** T2.1 (createStubEmbedder)
- **Família:** Input / Format
- **Cenário:** Plan T2.1 Deep Dive: `if (dimensions <= 0) throw new EmbedderError('dimensions must be > 0', ...)`. JavaScript semantics: `NaN <= 0` is `false`, `NaN <= anything` is `false`. Then `seededVector(text, NaN)` proceeds, `new Array(NaN)` throws `RangeError: Invalid array length`. Same for `Infinity` (passes `<= 0`, then array allocation fails) and `0.5` (non-integer; `new Array(0.5)` throws RangeError too).
- **Impacto:** Caller passes invalid dim (e.g., from environment-loaded config `Number(process.env.DIM)` when env var is malformed → NaN); receives untyped RangeError instead of EmbedderError. Inquebrável Rule 8 violated.
- **Fix sugerido:** T2.1 Deep Dive guard: `if (!Number.isInteger(dimensions) || dimensions <= 0) throw new EmbedderError('dimensions must be positive integer', null, { dimensions })`. Adicionar TDD: `stub_embedder_throws_EmbedderError_on_NaN_dim()`, `stub_embedder_throws_EmbedderError_on_non_integer_dim()`.

## SHOULD TEST

### EC-4: T3.2 — AbortError / user cancellation should NOT trigger retry
- **Task afetada:** T3.2 (embed/embedBatch with executeWithBackoff)
- **Teste sugerido:** `openai_embedder_propagates_AbortError_without_retry()` — inject mocked client that throws `new Error('AbortError')` (with `name === 'AbortError'`); assert `executeWithBackoff` does NOT retry AND propagates the abort error within 1 attempt count. T1.2 `executeWithBackoff` should add `if (err instanceof Error && err.name === 'AbortError') throw err` to skip the retry for caller-cancellations. Note: openai client 6.x supports AbortSignal; future R1.4 retrieval may pass signal through; even if R1.3 doesn't expose AbortSignal in `EmbedOptions` yet, the abort path should be respected when present.

### EC-5: T0.4 — openai 6.x response shape audit; T3.2 assumes `response.data.map(d => d.embedding)`
- **Task afetada:** T0.4 (openai bump) + T3.2 (embed impl)
- **Teste sugerido:** `openai_embedder_response_shape_smoke()` — in T0.4 smoke test, assert that openai@^6.41.0 `client.embeddings.create({input, model, dimensions})` Promise resolves to a `{ data: Array<{ embedding: number[] }> }` shape (per official openai-node docs). T0.4 audit sub-task should explicit verify this shape didn't change between 4.x → 6.x. If it changed, T3.2 needs adaptation. Document audit outcome in T0.4 acceptance criteria with explicit assertion.

### EC-6: T3.2 — Truncation re-encode boundary tokens count may exceed `maxInputTokens` by ±2
- **Task afetada:** T3.2 (truncateToLimit)
- **Teste sugerido:** `openai_embedder_truncation_re_encode_close_to_max_input_tokens()` — feed text whose `tokenizer.encode(text).length === 8200`; call truncation; re-encode the result; assert `tokenizer.encode(result).length <= 8191`. tiktoken BPE means slice + decode + re-encode boundary effects can produce ±1-2 token variance vs the slice length. Test ensures LoopScaleRag handles correctly: if re-encode exceeds 8191, openai API will 400. Either (a) trim to safer 8189 OR (b) re-encode + re-slice loop. Decide per measured behavior.

### EC-7: T2.1 + T5.1 — corpus.json must have distinct strings; gate fails if any two are identical
- **Task afetada:** T2.1 (stub-embedder.test.ts uses corpus) + T5.1 (dogfood-gate.test.ts uses same corpus)
- **Teste sugerido:** `corpus_fixture_has_10_distinct_strings()` — meta-test in `tests/integration/embedders/fixtures.test.ts` (NEW) asserting `JSON.parse(corpus.json).length === 10 AND new Set(corpus.json).size === 10`. Without this guard, accidental duplicate ('lorem ipsum' x2) makes `pairwise_max_cosine = 1.0` (same hash seed → same vector) → separation gate fails honestly but for the wrong reason (fixture defect, not embedder defect). Mirror R1.1 F-tests-2 dogfood title regex meta-test pattern.

## DOCUMENT

### EC-8: T1.2 — `executeWithBackoff` doesn't validate `maxRetries >= 1`; `maxRetries=0` loop never executes
- **Risco aceito:** With `maxRetries=0`, the `for` loop body never runs, falls through to "unreachable" `throw new Error('executeWithBackoff: unreachable')`. Edge case is caller-supplied invalid config (e.g., `createOpenAIEmbedder({ maxRetries: 0 })`). Caller responsibility per Inquebrável Rule 11 (YAGNI — don't over-validate internal helpers); default `maxRetries=3` ensures normal path. Could optionally add a single `if (maxRetries < 1) throw new EmbedderError(...)` at construct but minor surface area. Accepted as YAGNI risk.

### EC-9: T5.1 — OpenAI rate limit risk on local dev repeated runs of gated integration test
- **Risco aceito:** `it.skipIf(!process.env.OPENAI_API_KEY)` block runs against live OpenAI API when key is present. Developer running `npm run test:integration` repeatedly (10+ runs/hour) could hit OpenAI rate limits (varies by tier). CI never runs gated tests (key not provided). Risk is local dev only; non-critical for slice gate (aggregate metric remains stub-driven per Goal SMART target_value definition: "1 iff stub gates pass"). Acceptable; not worth adding skip-on-rate-limit logic.

## Resumo

| Task | Edges encontrados | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------------|----------|-------------|----------|
| T0.1 (F-arch-4) | 0 | 0 | 0 | 0 |
| T0.2 (F-arch-1) | 0 | 0 | 0 | 0 |
| T0.3 (CLAUDE.md) | 0 | 0 | 0 | 0 |
| T0.4 (openai bump) | 1 | 0 | 1 (EC-5) | 0 |
| T1.1 (types) | 0 | 0 | 0 | 0 |
| T1.2 (executeWithBackoff) | 1 | 0 | 0 | 1 (EC-8) |
| T1.3 (openai-tables) | 1 | 1 (EC-2 shared w/ T3.2) | 0 | 0 |
| T2.1 (StubEmbedder) | 2 | 1 (EC-3) | 1 (EC-7) | 0 |
| T3.1 (OpenAI scaffold) | 1 | 1 (EC-1) | 0 | 0 |
| T3.2 (embed impl) | 3 | 1 (EC-2 ref) | 2 (EC-4, EC-6) | 0 |
| T4.1 (subpath) | 0 | 0 | 0 | 0 |
| T5.1 (dogfood gate) | 1 | 0 | 1 (EC-7 ref) | 1 (EC-9) |

**Veredicto:** PLANO PRECISA DE AJUSTE

### Notas operacionais

- **EC-1 + EC-3 fixes são one-liners** — add `if (!validCondition) throw EmbedderError(...)` at construct.
- **EC-2 é plan inconsistency** entre T1.3 e T3.2 — fix em T1.3 Files to edit + Deep Dives.
- **EC-4 (AbortError) é honest preparação** para R1.4 retrieval que provavelmente passará AbortSignal — bom alinhamento.
- **EC-5 (response shape audit)** é genuinely a risk because plan didn't verify openai 4.x → 6.x compatibility empirically. Audit before T3.2 implementation.
- **EC-6 (truncation boundary)** é tiktoken BPE edge case — test ensures empirically.
- **EC-7 (corpus distinct)** mirrors R1.1 F-tests-2 protective pattern — adds fixture meta-test.
- **EC-8 + EC-9** documented per Inquebrável Rule 11 (YAGNI) — caller responsibility.

Após absorver os 3 MUST FIX (EC-1, EC-2, EC-3) + 4 SHOULD TEST (EC-4, EC-5, EC-6, EC-7), bump do plano para v1.1 e seguir para `/deps-audit r1-3-embedders` + `/plan-confidence r1-3-embedders`.
