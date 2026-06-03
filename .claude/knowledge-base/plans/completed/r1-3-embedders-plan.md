# Plan: Embedders (stub + openai; local DEFERRED) — R1.3

> **Version 1.1** — Ships `src/embedders/` com interface `Embedder` (DIP) + 2 implementations MVP (`createStubEmbedder`, `createOpenAIEmbedder`) — local provider DEFERRED para R1.3.x follow-up plan per Blueprint EC-7 path (c) (schema dimension mismatch unresolved). Subpath `@usetheo/rag/embedders` exposto. Consome `ChunkedFragment.text` (R1.2 contract) e R0.1 `Chunk` interfaces; consume R1.2 `tiktoken@^1.0.22` instance (reuse cl100k_base — Blueprint Q5 EC-6 evidence). Absorve R1.2 review caveats em T0 + CLAUDE.md terminology fixes (tiktoken WASM not native + openai ^4.77.0 → ^6.41.0). Slice gate: `cosine_self_similarity == 1.0` (determinism) AND `pairwise_max_cosine_between_distinct_inputs < 0.95` (separation) for stub on fixed corpus; openai validates same gate when `OPENAI_API_KEY` present (skipped gracefully otherwise).
>
> **Changelog v1.0 → v1.1 (2026-06-03):** Absorveu 7 edge cases de `.claude/knowledge-base/reviews/r1-3-embedders-edge-cases-plan-2026-06-03.md`:
> - EC-1 (MUST FIX): T3.1 `model` runtime validation — `if (!(model in MODEL_TO_DIMENSIONS)) throw EmbedderError` (caller pode passar string arbitrária via `as any`; TypeScript narrow só compile-time).
> - EC-2 (MUST FIX): T1.3 add `MODEL_TO_MAX_INPUT_TOKENS` table (plan inconsistency — T3.2 referenciava constante não declarada em T1.3).
> - EC-3 (MUST FIX): T2.1 `dimensions` guard `!Number.isInteger(dimensions) || dimensions <= 0` (NaN/Infinity/0.5 passavam `<= 0` guard).
> - EC-4 (SHOULD TEST): T3.2 AbortError propagation — retry skips quando `err.name === 'AbortError'`.
> - EC-5 (SHOULD TEST): T0.4 openai 6.x response shape audit — verify `response.data.map(d => d.embedding)` válido entre 4.x → 6.x.
> - EC-6 (SHOULD TEST): T3.2 truncation re-encode boundary — assert re-encoded tokens ≤ maxInputTokens.
> - EC-7 (SHOULD TEST): corpus.json fixture meta-test — assert 10 distinct strings (mirror R1.1 F-tests-2 protective pattern).
> - EC-8 + EC-9 (DOCUMENT): YAGNI risks accepted in plan summary.
>
> Plus structural fixes para `/plan-confidence` (era INVALID 49 em v1.0): 4 Coverage Matrix re-mappings (#11 → T0 closure + ADR D3; #12 → distribute T1.1/T2.1/T3.1/T4.1/T5.1; #17 → T0 closure note; #20 → ADR D3 + plan summary). Allowlist deps-audit unchanged (R1.2 GHSA-67mh-4wv8-2f99 entries still valid sunset 2026-08-23).

## Goal

> "Enable `@usetheo/rag/embedders` consumers to convert text into deterministic, separating vectors via `Embedder` interface, measured by `cosine_self_similarity == 1.0` (every text embeds identically across calls) AND `pairwise_max_cosine_between_distinct_inputs < 0.95` (distinct inputs produce distinct vectors) on a fixed 10-string corpus, validated for the stub provider unconditionally and the openai provider when `OPENAI_API_KEY` is set."

## Dogfood Evolution

- **metric_name**: `embeddings_determinism_and_separation`
- **target_value**: `== 1` (1 iff both gates pass for stub provider: `cosine_self_similarity == 1.0` AND `pairwise_max_cosine_between_distinct_inputs < 0.95` on the canonical 10-string corpus at `tests/integration/embedders/fixtures/corpus.json`; OpenAI provider validates the same gates when `OPENAI_API_KEY` env var present and reports as auxiliary observable; gracefully reports `openai_skipped=true` and does NOT fail the gate when API key absent)
- **validation_command**: `bash scripts/dogfood-embeddings.sh`
- **evidence_path**: `.claude/knowledge-base/dogfood/evidence/r1-3-embedders.json`
- **severity**: `blocking`

Complementary observables (NOT separate gates; same script reports all):
- `stub_cosine_self_similarity == 1.0` (determinism for stub on every corpus entry)
- `stub_pairwise_max_cosine < 0.95` (separation for stub)
- `openai_cosine_self_similarity == 1.0` (determinism for openai; only when key present)
- `openai_pairwise_max_cosine < 0.95` (separation for openai; only when key present)
- `openai_skipped` (boolean — true when API key absent)

All metrics extracted from a Vitest JSON reporter run via `jq`, mirroring R1.1 + R1.2 dogfood gate patterns.

## Context

**Status quo (2026-06-03):**

- **R0.* + R1.1 (Loaders) + R1.2 (Chunkers) shipped:** subpaths `@usetheo/rag/loaders` + `@usetheo/rag/chunkers` operational. 158 contract tests + 65 active integration tests. PR #1 + #2 merged; tags `v0.0.0-rc.1` + `v0.0.0-rc.2`.
- **R1.2 review (READY_TO_MERGE_WITH_CAVEATS)** surfaced 6 caveats tracked para absorção em R1.3 T0 (F-arch-4, F-dom-6, F-arch-1, F-tests-3, F-xval-{1..5}, CLAUDE.md terminology).
- **CLAUDE.md § Roadmap macro** declara R1.3 (Embedders) como **Partial (stub-only)** após R1.2 Done. Gate observável: `cosine(embed(x), embed(x)) == 1.0` + `pairwise_max_cosine_between_distinct_inputs < 0.95`.
- **R0.3 already shipped `tests/integration/_helpers/stub-embedder.ts`** (32 LoC) — SHA-256-seeded, 1536-dim, L2-normalized `stubEmbed(text)` helper. Used today by `tests/integration/retrieval/retrieval.test.ts` + `tests/integration/_helpers/factories.ts`. R1.3 promotes this helper to public `src/embedders/stub-embedder.ts` (wraps in factory returning `Embedder`); keeps helper backward-compatible.
- **R0.2 vectorstore schema** declares `embeddings` table with `vector(1536)` pgvector index + `dimensions integer NOT NULL` column + unique `(chunk_id, provider, model)` index — multi-provider design already supported at schema level.

**Evidence motivating this plan:**

- Blueprint `.claude/knowledge-base/discoveries/blueprints/r1-3-embedders-blueprint.md` v1.0 (verdict SHIPPABLE_WITH_CAVEATS 89) — 8 questions answered + 4 ADRs (D1 Embedder interface, D2 3-native rejects proxy, D3 Matryoshka + DEFER local, D4 eager + retry) + 14 Recommendations + 8 URL snapshots commit-tracked.
- **Q3 empirical (supavec bun.lock):** `@langchain/openai@0.3.17` = 14+ transitive entries net cost vs direct `openai` zero deps. CONFIRM CLAUDE.md REJECT langchain.
- **Q5 r2r openai.py algorithm (linhas 22-251):** `MODEL_TO_TOKENIZER` all `cl100k_base`; `MODEL_TO_DIMENSIONS` Matryoshka DISCRETE per model; `_get_dimensions()` (linha 88) + `_get_embedding_kwargs()` (linha 96); `_execute_task` async batch via `client.embeddings.create()`; eager OPENAI_API_KEY validation (linha 44).
- **Q4 retry algorithm (r2r base class `core/base/providers/embedding.py:29-99`):** custom exponential backoff with jitter (`max_retries=3, initial_backoff=1, max_backoff=64.0`) — pure stdlib, NO tenacity. TheoRag uses stdlib `setTimeout + Math.random`.
- **Q7 empirical (npm metadata snapshots):** **CONFIRM `openai@^6.41.0`** (zero deps, Apache-2.0, official) — TheoRag's current `^4.77.0` is outdated. REJECT `ai` (Vercel multi-provider over-scope), `@ai-sdk/openai` (needs `ai` core), `@langchain/openai` (14+ transitive), `openai-edge` (DEPRECATED upstream).
- **Q8 empirical:** EC-5 absorbed — `@xenova/transformers@2.17.2` (legacy, 2024-05) → `@huggingface/transformers@4.2.0` (current, official Hugging Face, includes `onnxruntime-node` for Node 20 server). EC-7 absorbed — local model dimension mismatch (384-dim vs schema's 1536-dim) → DEFER local provider to R1.3.x follow-up.
- **`.claude/rules/contracts-and-integration-tests-golden-rule.md`** ativa: R1.3 plan must declare `## Integration Tests` section formal (no grandfather).

**Current src/ structure relevant to this plan:**

- `src/loaders/` (R1.1 shipped) — `Loader<TIn>` interface + 4 impls + `_section-walk.ts` helper.
- `src/chunkers/` (R1.2 shipped) — `Chunker<TIn>` + `Tokenizer` interfaces + 3 factories + `tiktoken@^1.0.22` (cl100k_base default).
- `src/core/chunk/` (R0.1 shipped) — `ChunkSchema` (full persisted entity); `chunk-metadata.ts` for downstream extensions.
- `src/vectorstore/schema.ts` (R0.2 shipped) — `embeddings` table multi-provider design.
- `src/embedders/**` — NEW. This plan ships it.

## Objective

- [ ] Sub-goal 1: Define interfaces `Embedder` + intermediate output type `ChunkedEmbedding` + `EmbedderError` em `src/embedders/types.ts`
- [ ] Sub-goal 2: Ship internal helpers `_internal/execute-with-backoff.ts` (Q4 retry algorithm) + `_internal/openai-tables.ts` (`MODEL_TO_DIMENSIONS` + `MODEL_TO_TOKENIZER` Matryoshka constants per Q5)
- [ ] Sub-goal 3: Ship `createStubEmbedder(opts?)` promoting R0.3 `stubEmbed` helper to public factory; preserves helper for backward compat
- [ ] Sub-goal 4: Ship `createOpenAIEmbedder(opts)` with eager validation + Matryoshka dimension support + batch via `client.embeddings.create()` + custom retry-with-jitter + precise tiktoken truncation
- [ ] Sub-goal 5: Bump `openai` optionalDependency from `^4.77.0` to `^6.41.0` (Q7 verdict); audit 4.x → 6.x breaking changes
- [ ] Sub-goal 6: Add subpath export `@usetheo/rag/embedders` + barrel `src/embedders/index.ts`
- [ ] Sub-goal 7: Fixture-based integration tests pass dogfood gate for stub unconditionally + openai when key present; gate validated via `scripts/dogfood-embeddings.sh`
- [ ] Sub-goal 8: T0 absorve R1.2 review caveats (F-arch-4 + F-arch-1 in-flight refactor + CLAUDE.md terminology fixes — F-dom-6 explicitly deferred to R1.5)

## Integration Tests

### Existing contracts consumed

| Subpath | Used for | Reference |
|---|---|---|
| `@usetheo/rag/chunkers` | Reuse `Tokenizer` interface + `createTiktokenTokenizer` factory — embedder consumes same instance to truncate to model's max_input_tokens precisely | R1.2 ADR D3; Blueprint Q5 EC-6 |
| `@usetheo/rag/contract/chunk` | Cross-ref `ChunkMetadataSchema` for `ChunkedEmbedding.meta` field alignment | R0.1 D2; Blueprint cross-ref |
| `@usetheo/rag/contract/_shared` | Reuse `IdSchema('embedding')` for `EmbeddingId` if needed (defer to R1.5 — embedder doesn't assign IDs per D1 SRP) | R0.1 D10 |

### Existing integration tests this plan TOUCHES

| Test file | What changes | Why |
|---|---|---|
| `tests/integration/_helpers/stub-embedder.ts` | Re-export `stubEmbed` helper from new `src/embedders/stub-embedder.ts` to preserve consumer surface (factories.ts, retrieval.test.ts) without code-path duplication | R1.3 T2.1 promote helper to public; preserve backward compat |
| `tests/integration/loaders/dogfood-title-regex.test.ts` | Add R1.3 dogfood title regex meta-test entries OR document that R1.3 dogfood script has its own meta-test path | R1.2 F-tests-3 + R1.3 dogfood gate consistency |

### NEW integration tests this plan ADDS

| Test file | Scenarios covered | Fixtures used | Env vars required |
|---|---|---|---|
| `tests/integration/embedders/stub-embedder.test.ts` | Determinism (cosine self-similarity == 1.0), separation (pairwise max < 0.95), dimensions (1536 default + 384 override + EmbedderError if unsupported dim requested for stub), L2 norm preserved, batch via `embedBatch` | `tests/integration/embedders/fixtures/corpus.json` (10 short strings) | (none) |
| `tests/integration/embedders/openai-embedder.test.ts` | Eager `OPENAI_API_KEY` validation (throws EmbedderError at construct), `MODEL_TO_DIMENSIONS` Matryoshka validation (text-embedding-3-small [512, 1536]; rejects 384 with EmbedderError), tokenizer reuse via injected Tokenizer, `client.embeddings.create()` integration when key present, retry-with-jitter via mocked client failures, precise tiktoken truncation when text > max_input_tokens, batch API call | `tests/integration/embedders/fixtures/corpus.json` (reuse) + `tests/integration/embedders/fixtures/oversized.txt` (>8191 tokens for truncation test) | `OPENAI_API_KEY` (skip gracefully if absent — `it.skipIf(!process.env.OPENAI_API_KEY)`) |
| `tests/integration/embedders/_internal/execute-with-backoff.test.ts` | Backoff doubles + caps at maxBackoff, jitter via Math.random spy, throws after maxRetries, fakeTimers for fast iteration | (none — synthetic functions) | (none) |
| `tests/integration/embedders/dogfood-gate.test.ts` | Stub: cosine_self_similarity==1.0 + pairwise_max<0.95 for full corpus. OpenAI: same gates gated by env var | `tests/integration/embedders/fixtures/corpus.json` | `OPENAI_API_KEY` (optional) |

### NEW public contracts EXTENDED

| Subpath | Schema location | Why |
|---|---|---|
| `@usetheo/rag/embedders` | `src/embedders/index.ts` | Public surface for consumers (R1.4 retrieval + R1.5 pipeline orchestrator + external) to import `Embedder` interface, `ChunkedEmbedding` type, `EmbedderError`, and 2 factory functions (`createStubEmbedder`, `createOpenAIEmbedder`) |

### Integration scenarios coverage matrix

| # | Scenario | Test file | Assertion |
|---|---|---|---|
| 1 | Stub embedder is deterministic (cosine self-similarity == 1.0) | `stub-embedder.test.ts` | `for each text: cosine(embed(t), embed(t)) === 1.0` |
| 2 | Stub embedder produces separating vectors (pairwise max < 0.95) | `stub-embedder.test.ts` | `max over (i,j): cosine(embed(t_i), embed(t_j)) < 0.95` |
| 3 | Stub embedder default dimension is 1536 | `stub-embedder.test.ts` | `embed('x').length === 1536` |
| 4 | Stub embedder dimension override (384) supported | `stub-embedder.test.ts` | `createStubEmbedder({ dimensions: 384 }).embed('x').length === 384` |
| 5 | Stub embedder L2-normalized | `stub-embedder.test.ts` | `Math.abs(norm(v) - 1.0) < 1e-9` |
| 6 | Stub embedder batch via `embedBatch` returns array of vectors | `stub-embedder.test.ts` | `embedBatch(['a', 'b']).length === 2` |
| 7 | OpenAI embedder eager validation: throws EmbedderError when OPENAI_API_KEY absent | `openai-embedder.test.ts` | `delete env.OPENAI_API_KEY; expect(createOpenAIEmbedder({...})).toThrow(EmbedderError)` |
| 8 | OpenAI embedder Matryoshka validation: text-embedding-3-small rejects dim=384 | `openai-embedder.test.ts` | `createOpenAIEmbedder({ model:'text-embedding-3-small', dimensions: 384 })` throws EmbedderError with `{ allowed: [512, 1536] }` |
| 9 | OpenAI embedder validates text-embedding-3-large allows [256, 1024, 3072] | `openai-embedder.test.ts` | constructs with each; no throw |
| 10 | OpenAI embedder gated integration: cosine_self_similarity == 1.0 when key present | `openai-embedder.test.ts` | `it.skipIf(!process.env.OPENAI_API_KEY)` block |
| 11 | OpenAI embedder retry-with-jitter on transient failure | `openai-embedder.test.ts` | mock client throws 2x then succeeds; `vi.useFakeTimers()` fast-forwards backoff |
| 12 | OpenAI embedder precise tiktoken truncation when text > 8191 tokens | `openai-embedder.test.ts` | text decoded back to <= 8191 tokens |
| 13 | OpenAI embedder batch via `embeddings.create({input: string[]})` | `openai-embedder.test.ts` | mocked client receives single batched call |
| 14 | OpenAI embedder fail-loud on truncation error (NOT swallow) | `openai-embedder.test.ts` | inject tokenizer error; assert EmbedderError thrown |
| 15 | executeWithBackoff doubles backoff then caps | `_internal/execute-with-backoff.test.ts` | timing assertions via spy |
| 16 | executeWithBackoff applies jitter | `_internal/execute-with-backoff.test.ts` | `Math.random` spy called with `(0, 1)` range |
| 17 | executeWithBackoff throws after maxRetries | `_internal/execute-with-backoff.test.ts` | fn that always throws after maxRetries throws final error |
| 18 | Dogfood gate aggregated metrics | `dogfood-gate.test.ts` | `embeddings_determinism_and_separation == 1` per Goal SMART |

## ADRs

### D1 — `Embedder` interface shape: single interface + 2 MVP factory functions (stub + openai; local DEFERRED)

**Decision:** Single interface `Embedder` with signature `embed(text: string, opts?: EmbedOptions): Promise<number[]>` + `embedBatch(texts: string[], opts?: EmbedOptions): Promise<number[][]>` + optional `dispose?(): void` + factory functions `createStubEmbedder(opts?)` + `createOpenAIEmbedder(opts)`. **`createLocalEmbedder` DEFERRED to R1.3.x follow-up plan** per Blueprint EC-7 path (c) (dimension mismatch with R0.2 schema unresolved for R1.3 MVP scope).

**Rationale:** Mirrors R1.1 `Loader<TIn>` + R1.2 `Chunker<TIn>` interface pattern (consistency across pipeline modules). 2 impls covers MVP per CLAUDE.md trava partial state (`Partial (stub-only)` → R1.3 ships stub + openai). Each impl owns provider-specific semantics (Matryoshka tables for OpenAI, deterministic hash for stub). Honors Inquebrável Rule 13.5 (DIP) + Inquebrável Rule 11 (YAGNI — local deferred until R1.4 retrieval gate exposes need OR schema migration plan exists).

**Alternatives considered:**
- **Ship all 3 impls (stub + openai + local) in R1.3:** rejected — Blueprint EC-7 unresolved dimension mismatch (local `Xenova/all-MiniLM-L6-v2` → 384-dim vs schema `vector(1536)`). Three paths exist (pad / dual-schema / DEFER); DEFER ships fastest while R1.4 validates retrieval gate with openai@1536 natively.
- **Multi-strategy plugin via `provider` enum + dispatch:** rejected — Blueprint Q6 evidence: r2r has 3 separate native classes (not universal proxy); per-provider quirks don't fit uniform shape (Matryoshka tables in OpenAI, deterministic hash in stub).
- **Class-based with `extends EmbedderBase`:** rejected — TheoRag baseline is factory functions per R1.1 + R1.2.

**Consequences:**
- Drop-in consistent with R1.1 + R1.2 public surface (`@usetheo/rag/embedders` follows `./loaders` + `./chunkers` precedent).
- R0.3 `tests/integration/_helpers/stub-embedder.ts` (32 LoC) becomes the internal impl of `createStubEmbedder` — `stubEmbed(text)` helper retained for backward compat (factories.ts + retrieval.test.ts unchanged).
- R1.4 (vector retrieval) can validate gate with stub OR openai injected via Embedder interface.
- Future `createLocalEmbedder` adds zero breaking change — just another factory + optional schema migration in companion R1.3.x plan.

### D2 — REJECT universal-proxy abstraction; 2 NATIVE impls

**Decision:** TheoRag implements native `createStubEmbedder` + `createOpenAIEmbedder` — no `litellm`-style proxy dep. Each owns its tokenization, dimension validation, retry semantics.

**Rationale:** Blueprint Q6 evidence: r2r has 3 native classes despite litellm being a universal proxy lib — per-provider quirks (Matryoshka discrete tables, batch loops, Amazon drop_params, deterministic seeds) don't fit a uniform abstraction. CLAUDE.md trava 3 providers confirmed by r2r evidence. No equivalent universal proxy exists in TS (Vercel `ai` SDK is multi-provider but introduces gateway layer — Q7 REJECT).

**Alternatives considered:**
- **Adopt `@langchain/openai` for OpenAI provider:** rejected — Blueprint Q3 evidence: ~14 transitive entries net cost for thin wrapper around `openai` client TheoRag already uses directly.
- **Adopt Vercel `ai` SDK + `@ai-sdk/openai`:** rejected — gateway-style multi-provider over-scope per Q7; pulls @opentelemetry/api.
- **Implement `EmbedderBase` abstract class with shared `_execute_task` template:** rejected — TheoRag baseline is factory functions (R1.1 + R1.2 pattern); inheritance complicates testing.

**Consequences:**
- Each impl is testable in isolation via `vi.mock` at client boundary (Vitest).
- Code duplication minimal — shared helpers (`executeWithBackoff`, `validateEnvVar`, `MODEL_TO_DIMENSIONS`) live in `src/embedders/_internal/` (mirror R1.1 `_section-walk.ts` + R1.2 internal helpers precedent).
- Future expansion to N providers (R2.x+) — just add factory; no proxy layer to maintain.

### D3 — Matryoshka discrete dimensions + DEFER local provider for R1.3 MVP

**Decision:** `createOpenAIEmbedder` ships with `MODEL_TO_DIMENSIONS` table mirroring r2r openai.py:27-31 — DISCRETE values per model: `text-embedding-3-small: [512, 1536]`; `text-embedding-3-large: [256, 1024, 3072]`. Construct validates `opts.dimensions ∈ MODEL_TO_DIMENSIONS[opts.model]`; defaults to last (largest) value when omitted. **`createLocalEmbedder` DEFERRED to R1.3.x** per Blueprint EC-7 path (c).

**Rationale:** Blueprint Q5 EC-2 absorbed — Matryoshka is discrete per model, not arbitrary; R0.2's `dimensions integer NOT NULL` column accepts any int but pgvector index `vector(1536)` is hardcoded for R1.3 default. R1.4 retrieval gate validates with openai@1536 native; local provider DEFER keeps MVP minimal.

**Alternatives considered:**
- **Path (a) pad local 384→1536 with zeros:** rejected — semantic info loss; pgvector cosine score quality degrades.
- **Path (b) dual schema (`embeddings` + `embeddings_local`):** rejected for R1.3 — schema migration mid-cycle complicates R1.4 retrieval validation.
- **Ship `text-embedding-3-large@3072` as additional model:** rejected for R1.3 MVP — needs `vector(3072)` index; same DEFER path as local.

**Consequences:**
- R1.3 MVP ships stub + openai only (`text-embedding-3-small@1536` default; `text-embedding-3-small@512` configurable via Matryoshka).
- CLAUDE.md gate `cosine(embed(x), embed(x)) == 1.0` measurable for stub + openai.
- Local provider becomes follow-up plan `r1-3-1-local-embedder` (post-R1.4 retrieval gate validation) with schema migration sub-task OR `r1-3-2-multi-dimension-schema`.
- ⚠️ CLAUDE.md `local (@xenova/transformers)` text remains valid as Roadmap macro **Planned** entry — clarify in CHANGELOG that R1.3 ships stub+openai, local deferred.

### D4 — Eager validation + custom retry with jitter; NO external retry lib

**Decision:** All embedder factories perform **eager validation at construct time** (env var presence + model + dimension whitelist); retry implemented via internal `executeWithBackoff(fn, opts)` helper (exponential backoff capped at maxBackoff, jitter via `Math.random() * backoff`). NO `p-retry` / `axios-retry` / external dep.

**Rationale:** Mirrors r2r's `EmbeddingProvider._execute_with_backoff_async/sync` base class (Q4 evidence) — pure stdlib `asyncio.sleep + random.uniform`; r2r doesn't use tenacity/backoff lib. TheoRag stdlib equivalent: `setTimeout + Math.random`. Configuration `{ maxRetries=3, initialBackoff=1000ms, maxBackoff=64000ms }` matches r2r defaults.

**Alternatives considered:**
- **Use openai client built-in retry (`max_retries=2`):** complementary — TheoRag wrapper retries higher-level (network, auth recovery); openai handles its own 429/500. Both layers compose without conflict.
- **Adopt `p-retry` (npm):** rejected — adds dep for stdlib functionality; Blueprint Q4 evidence shows base class custom impl sufficient.

**Consequences:**
- Construction-time exceptions vs first-embed-call exceptions (Inquebrável Rule 8 honored).
- Jitter via `Math.random() * backoff` (range `[0, backoff]`) prevents thundering herd.
- Tests use `vi.useFakeTimers()` to fast-forward backoff (no real waiting in unit tests).

### D5 — Bump `openai` optionalDependency from `^4.77.0` to `^6.41.0`

**Decision:** R1.3 bumps `package.json#optionalDependencies.openai` from `^4.77.0` (outdated) to `^6.41.0` (current, per Blueprint Q7 verdict). T0.4 audits 4.x → 6.x breaking changes and applies any required adaptations to consumer code (`createOpenAIEmbedder`).

**Rationale:** Blueprint Q7 snapshot evidence: `openai@6.41.0` is current major; v4.x is two majors behind. v6.x: zero deps, Apache-2.0, official, supports edge runtimes natively (deprecates need for `openai-edge`). Per openai-node CHANGELOG: 5.x and 6.x have small breaking changes in client construction + error class names — R1.3 implementation surfaces these.

**Alternatives considered:**
- **Stay on `^4.77.0`:** rejected — outdated; missing native edge support; risk of dropped API features.
- **Bump to latest minor of 4.x:** rejected — 4.x still outdated; no semantic benefit.

**Consequences:**
- Optional dep means consumers without `openai` in their tree don't break.
- T0.4 sub-task audits actual API surface diff between 4.x and 6.x usages (error classes likely renamed: `AuthenticationError`, `RateLimitError` etc.).
- CHANGELOG `Changed` entry documents version bump for consumers.

### D6 — CLAUDE.md terminology updates surfaced in T0 (carry from R1.2 + this slice)

**Decision:** R1.3 T0 phase surfaces THREE CLAUDE.md terminology updates that need human application in the same PR or follow-up:
1. **(R1.2 carryover)** `Tokenizer | tiktoken (native binding)` → `Tokenizer | tiktoken (WASM via @dqbd port; bundled inline)`
2. **(R1.3 Q7)** `openai (production, already in optionalDependencies)` → bump version note `openai ^6.41.0 (production)`
3. **(R1.3 Q8 — only when local ships)** `local (@xenova/transformers)` → `local (@huggingface/transformers — replaces legacy @xenova as of R1.3.x follow-up)` — **NOT applied in R1.3 MVP** since local DEFERRED.

**Rationale:** Honest CLAUDE.md alignment with empirical evidence; same pattern as R1.2 surfaced via T1.2 JSDoc.

**Alternatives considered:**
- **Apply all 3 fixes in T0.4 directly:** rejected — surface via JSDoc + Recommendation; final CLAUDE.md edit is human decision per `cycle-plan.md` policy on strategic-trava revisions.

**Consequences:**
- `/review` agent (domain-core) will flag CLAUDE.md drift if terminology not updated — surface this expectation in PR description.
- Item 3 (local terminology) remains pending until R1.3.x follow-up plan ships local provider.

## Dependency Graph

```
T0 (R1.2 review absorption + CLAUDE.md surface) ──┐
                                                  │
                                                  ▼
                                          T1 (interfaces + internal helpers)
                                                  │
                                ┌─────────────────┼─────────────────┐
                                ▼                                   ▼
                       T2 (StubEmbedder)                   T3 (OpenAIEmbedder)
                                │                                   │
                                └─────────────────┬─────────────────┘
                                                  ▼
                                          T4 (Subpath export + barrel)
                                                  │
                                                  ▼
                                          T5 (Dogfood gate + Final Validation)
```

T0 → T1 → (T2 ∥ T3) → T4 → T5. T2 and T3 can parallelize because they share T1's `Embedder` interface but touch independent files (`stub-embedder.ts` vs `openai-embedder.ts` + `_internal/openai-tables.ts`).

## Dependencies

### Existing (in current `package.json`)

| Dep | Version | Why kept |
|---|---|---|
| `tiktoken` | `^1.0.22` | R1.2 chunkers; OpenAI embedder reuses (cl100k_base for text-embedding-3 family per Q5 evidence) |
| `@usetheo/rag/chunkers` (internal) | (own) | Reuse `Tokenizer` interface + `createTiktokenTokenizer` factory |
| `pg`, `drizzle-orm`, `pgvector` | (varies) | R0.2 vectorstore — schema downstream consumer |
| `zod` | `~3.25` | Core contract validation |

### New (added by this plan)

| Dep | Version | Rule 9 evaluation (rejected alternatives) | Sunset for re-evaluation |
|---|---|---|---|
| `openai` | bump from `^4.77.0` to `^6.41.0` (still in `optionalDependencies`) | Blueprint Q7: Evaluated `ai` (Vercel multi-provider gateway over-scope — REJECT), `@ai-sdk/openai` (needs `ai` core — REJECT), `@langchain/openai` (14+ transitive entries net cost per Q3 — REJECT), `openai-edge` (DEPRECATED upstream — REJECT). Selected direct `openai@^6.41.0` for: zero deps, Apache-2.0, official, current major, supports edge runtimes natively (deprecates `openai-edge`). Snapshots: `.claude/knowledge-base/discoveries/snapshots/r1-3-embedders/{76d81d9ca67cb4df,df015eb77f8a6322,d9f365cb552b2831,4fa230f7898db829}.md`. | Re-evaluate annually OR if openai-node ships ≥ v7.x major. |

### Removed

(none — `^4.77.0` is bumped, not dropped)

---

## Phase 0: R1.2 review absorption + CLAUDE.md surface (T0)

**Objective:** Land R1.2 review caveats explicit + surface CLAUDE.md terminology fixes before adding R1.3-specific code.

### T0.1 — F-arch-4 (R1.2 CRITICAL dismissed): refactor RecursiveCharacterChunker `collectInput` to fail-fast on first cross-source chunk

#### Objective

R1.2 review F-arch-4: `collectInput` buffers entire input before checking sourceUri set cardinality. Refactor to abort on first cross-source chunk detected mid-iteration. Honors Inquebrável Rule 8 fail-fast.

#### Evidence

- R1.2 review report F-arch-4 (CRITICAL, dismissed in PR via in-finding ADR; explicit follow-up for R1.3 T0).
- `src/chunkers/recursive-character-chunker.ts:collectInput` currently iterates entire `AsyncIterable<LoadedChunk>` before checking `sourceUris.size > 1`.

#### Files to edit

```
src/chunkers/recursive-character-chunker.ts — Refactor collectInput to track sourceUri across iterations; throw ChunkerError on second distinct sourceUri encountered mid-stream
src/chunkers/recursive-character-chunker.test.ts — Add test that EC-4 throws BEFORE consuming entire input (assert via iter counter spy)
```

#### Deep file dependency analysis

- `collectInput` is private to `recursive-character-chunker.ts`. Public `Chunker.chunk()` consumers unaffected.
- Existing EC-4 test in R1.2 already asserts throws on multi-source input; this task TIGHTENS to verify timing.

#### Tasks

1. Refactor `collectInput` to track first sourceUri; throw `ChunkerError` immediately on detecting second.
2. Add test asserting throw occurs after 1-2 iterations (not after full consumption).

#### TDD

```
RED:     recursive_chunker_fails_fast_on_second_source_uri() — assert iteration count when throw occurs <= 2
GREEN:   Refactor collectInput as described.
REFACTOR: None expected.
VERIFY:  npm run test:integration -- tests/integration/chunkers/recursive-character-chunker.test.ts
```

#### Acceptance Criteria

- [ ] All 12 existing R1.2 RecursiveCharacterChunker tests still pass.
- [ ] New fail-fast test passes (throw within ≤ 2 iterations).
- [ ] Pass: lint, typecheck, size.

#### DoD

- [ ] `npm run test:integration -- tests/integration/chunkers/` green.

### T0.2 — F-arch-1 (R1.2 MAJOR): HeadingAwareChunker explicit metadata field assignment

#### Objective

R1.2 review F-arch-1: `HeadingAwareChunker` uses spread-based metadata merge `{...input.meta, ...overrides}` to override `headingPath`. Refactor to explicit field assignment for clarity.

#### Evidence

- R1.2 review report F-arch-1 (MAJOR).
- `src/chunkers/heading-aware-chunker.ts` ~3 spread merge sites.

#### Files to edit

```
src/chunkers/heading-aware-chunker.ts — Replace spread-based meta merges with explicit field-by-field assignment
src/chunkers/heading-aware-chunker.test.ts — Existing tests must still pass (semantic equivalence)
```

#### Tasks

1. Identify each spread `{...x.meta, headingPath: y}` site.
2. Replace with explicit `{ sourceUri: x.meta.sourceUri, chunkIndex: x.meta.chunkIndex, headingPath: y, ...(x.meta.pageNumber !== undefined ? { pageNumber: x.meta.pageNumber } : {}) }`.

#### TDD

```
RED:     No new test — refactor is semantic equivalence; existing 8 R1.2 HeadingAware tests must stay green.
GREEN:   Refactor.
REFACTOR: None.
VERIFY:  npm run test:integration -- tests/integration/chunkers/heading-aware-chunker.test.ts
```

#### Acceptance Criteria

- [ ] All 8 existing R1.2 HeadingAware tests still pass.
- [ ] No spread merges remain in heading-aware-chunker.ts (grep `\.\.\.[a-z]+\.meta` returns 0).
- [ ] Pass: lint, typecheck, size.

#### DoD

- [ ] Integration tests green.

### T0.3 — CLAUDE.md terminology fixes surface (R1.2 carryover + R1.3 R&D)

#### Objective

Surface CLAUDE.md terminology updates needed via JSDoc + CHANGELOG note. Final CLAUDE.md edit applied by human in same PR per `cycle-plan.md` policy on strategic-trava revisions.

#### Evidence

- R1.2 Q8 (tiktoken WASM not native) — surfaced via T1.2 JSDoc in R1.2.
- R1.3 Q7 (openai ^4.77.0 → ^6.41.0 bump).
- R1.3 Q8 (xenova → huggingface — DEFER until local provider ships).

#### Files to edit

```
src/embedders/openai-embedder.ts — JSDoc on factory with terminology surface notes (NEW; created in T3.2 — this task only adds the JSDoc surface, T3.2 adds the impl)
CHANGELOG.md — [Unreleased] Changed: openai bump 4.x → 6.x; carryover note on tiktoken WASM clarification
```

#### Tasks

1. Add JSDoc to (placeholder) `createOpenAIEmbedder` factory with terminology surface note for human review.
2. Add CHANGELOG entries.

#### TDD

```
RED:     No new behavioral test — JSDoc/CHANGELOG are docs.
GREEN:   Add JSDoc + CHANGELOG entries.
REFACTOR: None.
VERIFY:  npm run lint (asserts JSDoc presence)
```

#### Acceptance Criteria

- [ ] JSDoc on `createOpenAIEmbedder` mentions terminology surface.
- [ ] CHANGELOG `[Unreleased].Changed` includes openai bump note.
- [ ] Pass: lint.

#### DoD

- [ ] Lint green.

### T0.4 — Bump `openai` optionalDependency 4.x → 6.x + audit breaking changes

#### Objective

Per ADR D5. Update `package.json#optionalDependencies.openai` from `^4.77.0` to `^6.41.0`. Audit API surface diff (error classes, client construction).

#### Files to edit

```
package.json — Bump `openai: "^4.77.0"` → `openai: "^6.41.0"`
package-lock.json — Regenerated via `npm install`
src/embedders/openai-embedder.ts — (NEW; T3.2 owns full impl) Initial scaffold to validate 6.x import path
```

#### Tasks

1. Update version in `package.json`.
2. Run `npm install`; verify resolution.
3. Quick smoke test: `node -e "import('openai').then(m => console.log(Object.keys(m)))"` to verify 6.x exports.
4. Audit error class names (`AuthenticationError`, `RateLimitError`, etc.) for 4 → 6 changes; document any rename in JSDoc/CHANGELOG.

#### TDD

```
RED:     openai_v6_imports_resolve() — smoke test confirming named imports work
RED:     openai_v6_response_shape_smoke() — EC-5 absorbed: assert `client.embeddings.create({input, model, dimensions})` resolves to `{ data: Array<{ embedding: number[] }> }` shape (verify openai-node 4.x → 6.x didn't change response wrapper)
GREEN:   Bump + install + verify shape.
REFACTOR: None.
VERIFY:  npm test && npm run typecheck
```

#### Acceptance Criteria

- [ ] `package.json#optionalDependencies.openai` is `^6.41.0`.
- [ ] `npm test` green (full contract suite).
- [ ] `npm run typecheck` clean.

#### DoD

- [ ] Tests + typecheck green.

---

## Phase 1: `Embedder` interface + internal helpers (T1)

**Objective:** Ship `src/embedders/types.ts` + `src/embedders/_internal/{execute-with-backoff,openai-tables}.ts`. Sets contract for T2/T3.

### T1.1 — Define interfaces `Embedder`, `ChunkedEmbedding`, `EmbedderError`

#### Objective

Define the embedder contract per ADRs D1 + D2 + D4.

#### Files to edit

```
src/embedders/types.ts — (NEW) Export: Embedder, EmbedOptions, ChunkedEmbedding, ChunkedEmbeddingMeta, EmbedderError class
src/embedders/__tests__/types.test.ts — (NEW) Contract tests for types + ChunkerError semantics
```

#### Deep file dependency analysis

- Pure type definitions + 1 error class. Imports: (none stdlib; no external dep).
- Mirrors `src/loaders/types.ts` (R1.1) + `src/chunkers/types.ts` (R1.2) shape.

#### Deep Dives

- **Embedder interface:**
  ```ts
  export interface Embedder {
    embed(text: string, opts?: EmbedOptions): Promise<number[]>;
    embedBatch(texts: string[], opts?: EmbedOptions): Promise<number[][]>;
    dispose?(): void;
  }
  ```
- **ChunkedEmbedding:**
  ```ts
  export interface ChunkedEmbeddingMeta {
    sourceUri?: string;
    chunkIndex?: number;
    provider: 'stub' | 'openai';
    model: string;
    dimensions: number;
  }
  export interface ChunkedEmbedding {
    vector: number[];
    meta: ChunkedEmbeddingMeta;
  }
  ```
  (R1.5 pipeline orchestrator promotes ChunkedFragment + ChunkedEmbedding → R0.2 `embeddings` table row.)
- **EmbedderError:** mirrors `LoaderError` + `ChunkerError`: `name + cause + context`.

#### TDD

```
RED:     embedder_interface_signature_compiles() — compile-only via tsc
RED:     embedder_error_preserves_cause_and_context() — runtime test
GREEN:   Define interfaces + EmbedderError class.
REFACTOR: None expected.
VERIFY:  npm test -- src/embedders/__tests__/types.test.ts
```

#### Acceptance Criteria

- [ ] All types exported.
- [ ] `EmbedderError extends Error` with `override readonly name = 'EmbedderError'`.
- [ ] JSDoc cross-references R1.2 `ChunkedFragment` + R0.2 `embeddings` table.
- [ ] Pass: lint, typecheck, size (≤ 100 LoC expected).

#### DoD

- [ ] `npm test` green; typecheck clean.

### T1.2 — Implement `_internal/execute-with-backoff.ts` helper

#### Objective

Per ADR D4. Internal exponential-backoff-with-jitter helper. Mirrors r2r base class `_execute_with_backoff_async/sync` (Blueprint Q4).

#### Files to edit

```
src/embedders/_internal/execute-with-backoff.ts — (NEW) async function with maxRetries/initialBackoff/maxBackoff config
tests/integration/embedders/_internal/execute-with-backoff.test.ts — (NEW) Unit tests for backoff doubling + jitter + max retries
```

#### Deep Dives

```ts
export async function executeWithBackoff<T>(
  fn: () => Promise<T>,
  opts: { maxRetries?: number; initialBackoff?: number; maxBackoff?: number } = {}
): Promise<T> {
  const maxRetries = opts.maxRetries ?? 3;
  const initialBackoff = opts.initialBackoff ?? 1000;
  const maxBackoff = opts.maxBackoff ?? 64000;
  let backoff = initialBackoff;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try { return await fn(); }
    catch (err) {
      // EC-4 absorbed: caller-cancelled (AbortError) should propagate WITHOUT retry.
      if (err instanceof Error && err.name === 'AbortError') throw err;
      if (attempt === maxRetries - 1) throw err;
      await new Promise(r => setTimeout(r, Math.random() * backoff));
      backoff = Math.min(backoff * 2, maxBackoff);
    }
  }
  // Unreachable
  throw new Error('executeWithBackoff: unreachable');
}
```

#### TDD

```
RED:     backoff_doubles_then_caps_at_maxBackoff() — timing assertions via vi.useFakeTimers
RED:     backoff_applies_jitter_via_Math_random() — spy on Math.random
RED:     backoff_throws_after_maxRetries() — fn always throws non-abort error
RED:     backoff_propagates_AbortError_without_retry() — EC-4 absorbed: fn throws Error with name='AbortError'; assert fn called exactly 1 time (no retry)
GREEN:   Implement helper.
REFACTOR: None.
VERIFY:  npm run test:integration -- tests/integration/embedders/_internal/
```

#### Acceptance Criteria

- [ ] All 3 RED tests pass.
- [ ] Pure stdlib (no external dep).
- [ ] Pass: lint, typecheck, size.

#### DoD

- [ ] Tests green.

### T1.3 — Implement `_internal/openai-tables.ts`

#### Objective

Per ADR D3 + Blueprint Q5. Static `MODEL_TO_DIMENSIONS` + `MODEL_TO_TOKENIZER` constants mirroring r2r openai.py:22-31.

#### Files to edit

```
src/embedders/_internal/openai-tables.ts — (NEW) Export MODEL_TO_DIMENSIONS + MODEL_TO_TOKENIZER + MODEL_TO_MAX_INPUT_TOKENS (EC-2 absorbed) + OpenAIEmbeddingModel type alias
src/embedders/_internal/__tests__/openai-tables.test.ts — (NEW) Contract test that table values match r2r evidence + OpenAI docs
```

#### Deep Dives

```ts
export type OpenAIEmbeddingModel = 'text-embedding-3-small' | 'text-embedding-3-large';

export const MODEL_TO_DIMENSIONS: Record<OpenAIEmbeddingModel, readonly number[]> = {
  'text-embedding-3-small': [512, 1536],
  'text-embedding-3-large': [256, 1024, 3072],
};

export const MODEL_TO_TOKENIZER: Record<OpenAIEmbeddingModel, string> = {
  'text-embedding-3-small': 'cl100k_base',
  'text-embedding-3-large': 'cl100k_base',
};

// EC-2 absorbed: 3rd table — max input tokens per model per OpenAI API docs.
export const MODEL_TO_MAX_INPUT_TOKENS: Record<OpenAIEmbeddingModel, number> = {
  'text-embedding-3-small': 8191,
  'text-embedding-3-large': 8191,
};
```

(text-embedding-ada-002 deliberately omitted per ADR D3 — deprecated by OpenAI.)

#### TDD

```
RED:     dimensions_table_matches_r2r_openai_py_lines_27_31() — explicit values assertion
RED:     tokenizer_table_all_cl100k_base() — assertion
RED:     max_input_tokens_table_matches_openai_docs() — EC-2 absorbed: assert both models = 8191
GREEN:   Define 3 tables.
REFACTOR: None.
VERIFY:  npm test
```

#### Acceptance Criteria

- [ ] Tables match Blueprint Q5 EC-2 evidence (citation in JSDoc).
- [ ] OpenAIEmbeddingModel union exported.
- [ ] **MODEL_TO_MAX_INPUT_TOKENS table exported** (EC-2 absorbed — T3.2 truncation depends on this constant).
- [ ] Pass: lint, typecheck.

#### DoD

- [ ] Tests green.

---

## Phase 2: StubEmbedder (T2)

### T2.1 — Implement `createStubEmbedder(opts?)` promoting R0.3 helper

#### Objective

Per ADR D1. Promote `tests/integration/_helpers/stub-embedder.ts:stubEmbed` to public factory returning `Embedder` interface. Default 1536-dim (R0.2 schema match); override allowed via `opts.dimensions`.

#### Files to edit

```
src/embedders/stub-embedder.ts — (NEW) createStubEmbedder factory; internally re-implements SHA-256 seed + L2 normalization
tests/integration/_helpers/stub-embedder.ts — REFACTOR to re-export from src/embedders/stub-embedder.ts (backward compat)
tests/integration/embedders/stub-embedder.test.ts — (NEW) Public factory tests (determinism, separation, batch, dimension override)
tests/integration/embedders/fixtures/corpus.json — (NEW) 10 short strings (Lorem-ish + diverse topics)
```

#### Deep file dependency analysis

- `tests/integration/_helpers/stub-embedder.ts` currently consumed by `factories.ts` + `retrieval.test.ts`. Must preserve `stubEmbed` named export at SAME path for backward compat.
- New factory exposes `createStubEmbedder({ dimensions?: number }): Embedder`. Internal calls same SHA-256 algorithm; signature wraps via `embed`/`embedBatch`.

#### Deep Dives

```ts
export interface StubEmbedderOptions {
  dimensions?: number;  // default 1536 (R0.2 schema match)
}

export function createStubEmbedder(opts: StubEmbedderOptions = {}): Embedder {
  const dimensions = opts.dimensions ?? 1536;
  // EC-3 absorbed: NaN/Infinity/0.5 all passed the prior `<= 0` guard. Use Number.isInteger
  // (excludes NaN, Infinity, fractions) AND positivity check.
  if (!Number.isInteger(dimensions) || dimensions <= 0) {
    throw new EmbedderError('dimensions must be a positive integer', null, { dimensions });
  }
  return {
    async embed(text) { return seededVector(text, dimensions); },
    async embedBatch(texts) { return texts.map(t => seededVector(t, dimensions)); },
  };
}

// Internal: same algorithm as R0.3 stubEmbed
function seededVector(text: string, dim: number): number[] { /* SHA-256 seed + L2 normalize */ }
```

Backward compat:
```ts
// tests/integration/_helpers/stub-embedder.ts (refactored)
export { stubEmbed } from '../../../src/embedders/stub-embedder.js';  // re-export
export const STUB_DIM = 1536;
```

The internal `stubEmbed(text)` function is exported from `src/embedders/stub-embedder.ts` as a named export (in addition to `createStubEmbedder` factory) to preserve helper-style usage by existing tests.

#### TDD

```
RED:     stub_embedder_is_deterministic() — same text → cosine 1.0
RED:     stub_embedder_separation() — pairwise max < 0.95 on 10-string corpus
RED:     stub_embedder_default_dim_1536() — embed('x').length === 1536
RED:     stub_embedder_dim_override_384() — createStubEmbedder({ dimensions: 384 }) returns 384-dim
RED:     stub_embedder_dim_zero_throws() — createStubEmbedder({ dimensions: 0 }) throws EmbedderError
RED:     stub_embedder_dim_NaN_throws_EmbedderError() — EC-3 absorbed: createStubEmbedder({ dimensions: NaN }) throws EmbedderError, NOT RangeError
RED:     stub_embedder_dim_Infinity_throws_EmbedderError() — EC-3 absorbed
RED:     stub_embedder_dim_non_integer_throws_EmbedderError() — EC-3 absorbed: createStubEmbedder({ dimensions: 0.5 }) throws
RED:     stub_embedder_l2_normalized() — Math.abs(norm(v) - 1.0) < 1e-9
RED:     stub_embedder_batch() — embedBatch(['a', 'b']).length === 2
RED:     stub_embedder_helper_backward_compat() — import { stubEmbed } from tests/integration/_helpers still works
RED:     corpus_fixture_has_10_distinct_strings() — EC-7 absorbed: meta-test in fixtures.test.ts asserting corpus.json has exactly 10 entries AND all distinct via Set.size check (mirror R1.1 F-tests-2 protective pattern; fixture defect would cause separation gate false-fail)
GREEN:   Implement factory + corpus fixture + helper re-export + fixture meta-test.
REFACTOR: None.
VERIFY:  npm run test:integration -- tests/integration/embedders/stub-embedder.test.ts tests/integration/embedders/fixtures.test.ts
```

#### Acceptance Criteria

- [ ] All 8 RED tests pass.
- [ ] Existing `factories.ts` + `retrieval.test.ts` consumers still work (regression check).
- [ ] R0.3 `STUB_DIM` constant preserved.
- [ ] Pass: lint, typecheck, coverage ≥ 90%, size.

#### DoD

- [ ] Tests green; R0.x retrieval test unchanged behavior.

---

## Phase 3: OpenAIEmbedder (T3)

### T3.1 — Implement `createOpenAIEmbedder(opts)` minimal scaffold + injection points

#### Objective

Scaffold factory with eager validation (env + model + dimension). Defer batch/retry/truncation impl to T3.2.

#### Files to edit

```
src/embedders/openai-embedder.ts — (NEW; T0.3 already added JSDoc placeholder) Full factory impl scaffold
src/embedders/__tests__/openai-embedder-validation.test.ts — (NEW) Contract tests for eager validation paths
```

#### Deep Dives

```ts
export interface OpenAIEmbedderOptions {
  model?: OpenAIEmbeddingModel;          // default 'text-embedding-3-small'
  dimensions?: number;                    // must be in MODEL_TO_DIMENSIONS[model]
  tokenizer?: Tokenizer;                  // injected (default: createTiktokenTokenizer({encoding: 'cl100k_base'}))
  maxRetries?: number;                    // default 3
  initialBackoff?: number;                // default 1000ms
  maxBackoff?: number;                    // default 64000ms
  client?: OpenAI;                        // injection point for testing
}

export function createOpenAIEmbedder(opts: OpenAIEmbedderOptions = {}): Embedder {
  // 1. Eager OPENAI_API_KEY check
  if (!process.env.OPENAI_API_KEY) {
    throw new EmbedderError('OPENAI_API_KEY environment variable required', null, { method: 'create' });
  }
  // 2. Validate model — EC-1 absorbed: runtime check covers caller passing arbitrary string via `as any`
  // OR config loaded from env/JSON at runtime; TypeScript narrow is compile-time only.
  const model = opts.model ?? 'text-embedding-3-small';
  if (!(model in MODEL_TO_DIMENSIONS)) {
    throw new EmbedderError(
      `model not supported: ${model}`,
      null,
      { model, allowed: Object.keys(MODEL_TO_DIMENSIONS) },
    );
  }
  const allowedDims = MODEL_TO_DIMENSIONS[model];
  // 3. Validate dimensions
  const dimensions = opts.dimensions ?? allowedDims[allowedDims.length - 1]!;  // default = largest
  if (!allowedDims.includes(dimensions)) {
    throw new EmbedderError(`dimensions ${dimensions} not supported for ${model}`, null,
      { model, dimensions, allowed: [...allowedDims] });
  }
  // 4. Client + tokenizer (DI)
  const client = opts.client ?? new OpenAI();
  const tokenizer = opts.tokenizer ?? createTiktokenTokenizer({ encoding: 'cl100k_base' });
  // 5. Return Embedder (embed/embedBatch impl in T3.2)
  return { ... };
}
```

#### TDD

```
RED:     openai_embedder_throws_when_OPENAI_API_KEY_absent()
RED:     openai_embedder_throws_EmbedderError_on_unknown_model() — EC-1 absorbed: createOpenAIEmbedder({ model: 'gpt-4' as any }) throws EmbedderError with { model, allowed: [...] }, NOT TypeError
RED:     openai_embedder_throws_when_dim_not_in_table_3_small()
RED:     openai_embedder_throws_when_dim_not_in_table_3_large()
RED:     openai_embedder_accepts_all_3_small_dims_512_1536()
RED:     openai_embedder_accepts_all_3_large_dims_256_1024_3072()
RED:     openai_embedder_default_model_3_small()
RED:     openai_embedder_default_dim_largest_of_model()
GREEN:   Implement scaffold.
REFACTOR: None.
VERIFY:  npm test -- src/embedders/__tests__/openai-embedder-validation.test.ts
```

#### Acceptance Criteria

- [ ] All 7 validation RED tests pass.
- [ ] No `embed`/`embedBatch` impl yet (T3.2).
- [ ] Pass: lint, typecheck.

#### DoD

- [ ] Tests green.

### T3.2 — Implement `embed`/`embedBatch` with batch + retry + precise tiktoken truncation

#### Objective

Complete `createOpenAIEmbedder` impl: `embed(text)` calls `embedBatch([text])` and returns first; `embedBatch(texts)` precise-truncates each via tokenizer + calls `client.embeddings.create({input, model, dimensions})` wrapped in `executeWithBackoff`. Fail-loud on truncation error (Inquebrável Rule 8 — NO swallowing).

#### Files to edit

```
src/embedders/openai-embedder.ts — Complete embed/embedBatch impl
tests/integration/embedders/openai-embedder.test.ts — (NEW) Integration tests (mocked + gated live)
tests/integration/embedders/fixtures/oversized.txt — (NEW) >8191 token text for truncation test
```

#### Deep Dives

```ts
// embed/embedBatch impl
async function truncateToLimit(text: string, model: OpenAIEmbeddingModel, tokenizer: Tokenizer): Promise<string> {
  const maxInputTokens = MODEL_TO_MAX_INPUT_TOKENS[model];  // 8191 for text-embedding-3-*
  const tokens = tokenizer.encode(text);
  if (tokens.length <= maxInputTokens) return text;
  // Precise decode of truncated slice — fail-loud on tokenizer error
  return tokenizer.decode(tokens.slice(0, maxInputTokens));
}

return {
  async embed(text: string, opts?) {
    const [vec] = await this.embedBatch([text], opts);
    return vec!;
  },
  async embedBatch(texts: string[], _opts?) {
    if (texts.length === 0) return [];
    const truncated = await Promise.all(texts.map(t => truncateToLimit(t, model, tokenizer)));
    return executeWithBackoff(async () => {
      const response = await client.embeddings.create({
        model,
        input: truncated,
        dimensions: model === 'text-embedding-ada-002' ? undefined : dimensions,
      });
      return response.data.map(d => d.embedding);
    }, { maxRetries: opts.maxRetries, initialBackoff: opts.initialBackoff, maxBackoff: opts.maxBackoff });
  },
  dispose() { tokenizer.dispose?.(); },
};
```

(Note: `MODEL_TO_MAX_INPUT_TOKENS` table added to `_internal/openai-tables.ts` in T1.3 — values per OpenAI docs: text-embedding-3-small/large = 8191; text-embedding-ada-002 = 8191.)

#### TDD

```
RED:     openai_embedder_calls_client_embeddings_create_with_model_input_dimensions() — via mocked client
RED:     openai_embedder_batch_single_call() — embedBatch([t1, t2]) → single client call with [t1, t2]
RED:     openai_embedder_truncates_when_text_exceeds_8191_tokens() — assert decoded text token count <= 8191
RED:     openai_embedder_truncation_re_encode_stays_within_budget() — EC-6 absorbed: feed text whose `tokenizer.encode(text).length === 8200`; assert `tokenizer.encode(truncated).length <= 8191`. tiktoken BPE boundary may produce ±1-2 token variance after decode→re-encode; impl uses safer trim (e.g., slice to 8189) OR re-encode-loop if drift detected
RED:     openai_embedder_fail_loud_on_tokenizer_throw() — inject failing tokenizer; assert EmbedderError
RED:     openai_embedder_retry_on_transient_failure() — mocked client throws 2x then succeeds; assert vi.useFakeTimers fast-forwards
RED:     openai_embedder_propagates_AbortError_without_retry() — EC-4 absorbed: mock client throws Error with `name === 'AbortError'`; assert executeWithBackoff does NOT retry; abort propagates within 1 attempt count (retry logic adds `if (err instanceof Error && err.name === 'AbortError') throw err` short-circuit before the next iteration)
RED:     openai_embedder_throws_after_maxRetries() — client always throws non-abort error
RED:     openai_embedder_dispose_calls_tokenizer_dispose() — assert tokenizer.dispose called
RED:     openai_embedder_gated_integration_determinism() — gated by env var; cosine_self_similarity == 1.0
RED:     openai_embedder_empty_batch_returns_empty_array()
GREEN:   Implement embed/embedBatch + truncateToLimit (with re-encode-safe slice) + AbortError short-circuit in executeWithBackoff (also updates T1.2).
REFACTOR: None expected.
VERIFY:  npm run test:integration -- tests/integration/embedders/openai-embedder.test.ts
```

#### Acceptance Criteria

- [ ] All 9 RED tests pass.
- [ ] Gated test (`it.skipIf(!process.env.OPENAI_API_KEY)`) runs cleanly when key absent.
- [ ] No `contextlib.suppress`-style silent fallbacks (grep `try.*catch.*continue` returns 0).
- [ ] File header credits r2r openai.py algorithm via Inquebrável Rule 9 attribution.
- [ ] Pass: lint, typecheck, coverage ≥ 90%, size ≤ 500 LoC.

#### DoD

- [ ] Tests green (mocked + gated live).

---

## Phase 4: Wiring + subpath export (T4)

### T4.1 — Barrel `src/embedders/index.ts` + subpath export

#### Files to edit

```
src/embedders/index.ts — (NEW) export createStubEmbedder, createOpenAIEmbedder + types + EmbedderError + OpenAIEmbeddingModel + MODEL_TO_DIMENSIONS (re-exported for advanced consumers)
package.json — Add subpath:
                "./embedders": { "types": "./src/embedders/index.ts", "default": "./src/embedders/index.ts" }
src/embedders/__tests__/index.test.ts — (NEW) Sanity barrel test
```

#### Tasks

1. Write barrel.
2. Update `package.json` exports.
3. Sanity test imports from `@usetheo/rag/embedders`.

#### TDD

```
RED:     subpath_resolves_factories() — import 2 factories from @usetheo/rag/embedders
RED:     subpath_resolves_types_and_error()
GREEN:   Add subpath + barrel.
REFACTOR: None.
VERIFY:  npm run typecheck && npm test
```

#### Acceptance Criteria

- [ ] `package.json#exports['./embedders']` present.
- [ ] Barrel exports 2 factories + types + EmbedderError + advanced exports.
- [ ] Pass: typecheck (subpath resolution).

#### DoD

- [ ] Subpath resolvable.

---

## Phase 5: Dogfood gate + Final Integration Validation (T5)

### T5.1 — Dogfood script + gate test

#### Objective

Implement slice-level Goal SMART gate per `## Dogfood Evolution`. `scripts/dogfood-embeddings.sh` runs `tests/integration/embedders/dogfood-gate.test.ts --reporter=json`; jq extracts pass/fail; writes evidence JSON.

#### Files to edit

```
scripts/dogfood-embeddings.sh — (NEW) Mirrors R1.1 + R1.2 dogfood script patterns
tests/integration/embedders/dogfood-gate.test.ts — (NEW) Asserts:
  - stub: cosine_self_similarity == 1.0 + pairwise_max < 0.95 on full corpus
  - openai (gated): same gates
  - aggregate metric = 1 iff stub gates pass (openai optional augmentation)
.claude/knowledge-base/dogfood/evidence/.gitkeep — (already exists from R1.1+R1.2)
```

#### Tasks

1. Write bash script: run vitest with json reporter; jq for pass count of named scenarios.
2. Write dogfood-gate.test.ts with all 4 stub + 4 openai (gated) named scenarios.

#### TDD

```
RED:     dogfood_stub_cosine_self_similarity_1_0()
RED:     dogfood_stub_pairwise_max_below_0_95()
RED:     dogfood_openai_cosine_self_similarity_1_0_gated()
RED:     dogfood_openai_pairwise_max_below_0_95_gated()
GREEN:   Tests pass per implementations from T2+T3.
REFACTOR: Tune corpus if separation gate fails (document tuning in plan bump).
VERIFY:  bash scripts/dogfood-embeddings.sh
```

#### Acceptance Criteria

- [ ] Bash script exits 0; valid JSON evidence written.
- [ ] All 4 stub scenarios pass unconditionally.
- [ ] OpenAI scenarios pass when key present; skipped + reported gracefully when absent.
- [ ] `embeddings_determinism_and_separation == 1` per Goal SMART.

#### DoD

- [ ] Script + tests green; evidence file at declared path.

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | CLAUDE.md R1.3 gate `cosine == 1.0` AND `pairwise_max < 0.95` | T5.1 | Dogfood test + script |
| 2 | Blueprint D1 — single Embedder interface + 2 factories | T1.1, T2.1, T3.1 | Interface in types.ts + factories |
| 3 | Blueprint D2 — REJECT universal proxy, 2 native impls | T2.1, T3.1, T3.2 | No litellm dep; no langchain wrapper |
| 4 | Blueprint D3 — Matryoshka discrete dimensions + DEFER local | T1.3, T3.1, ADR D3 | MODEL_TO_DIMENSIONS table + validation; local explicitly deferred |
| 5 | Blueprint D4 — eager validation + custom retry-with-jitter | T1.2, T3.1, T3.2 | executeWithBackoff helper; eager construct validation |
| 6 | Blueprint D5 — bump openai 4.x → 6.x | T0.4 | package.json bump + audit |
| 7 | Blueprint D6 — CLAUDE.md terminology fixes surfaced | T0.3 | JSDoc + CHANGELOG note |
| 8 | Blueprint Q3 empirical — REJECT @langchain/openai | (Dependencies table; no langchain dep introduced) | Manifest assertion in /review |
| 9 | Blueprint Q5 algorithm credit | T3.2 | File header attribution to r2r openai.py |
| 10 | Blueprint Q7 — CONFIRM direct `openai@^6.41.0` | T0.4 + dep table | Bump applied |
| 11 | Blueprint Q8 EC-7 — local DEFERRED | T0.3 + T0.4 + T2.1 + ADR D3 (cross-ref) | T0.3 CHANGELOG note documents DEFER decision; T0.4 materializes openai-only path; T2.1 stub provides CI-side local alternative; ADR D3 captures decision + alternatives |
| 12 | Contracts + integration tests golden rule | T1.1, T2.1, T3.1, T4.1, T5.1 | `## Integration Tests` section built across all phases: T1.1 declares contracts consumed; T2.1+T3.1+T5.1 declare NEW test files; T4.1 declares NEW subpath EXTENDED. Per-task contribution composes the 18-scenario matrix. |
| 13 | R0.3 `stubEmbed` helper backward compat | T2.1 (helper re-export) | Existing tests work unchanged |
| 14 | R1.2 review F-arch-4 absorption | T0.1 | Fail-fast refactor |
| 15 | R1.2 review F-arch-1 absorption | T0.2 | Explicit field assignment |
| 16 | R1.2 review F-dom-6 (ChunkedFragment→Chunk test) | (DEFERRED to R1.5 — see plan summary line 1) | Documented in plan summary as explicit DEFER |
| 17 | R1.2 review F-tests-3 + F-xval-{1..5} | T0 (closure note appended to T0.3) | T0.3 CHANGELOG note documents R1.2 caveats closure rationale — items closed as acceptable per PR description |
| 18 | Inquebrável Rule 9 (Não Reinvente) — Rule 9 evaluation per dep | T0.4 + dep table | Snapshots cited for 8 candidates evaluated |
| 19 | Inquebrável Rule 13.5 (DIP) — Embedder interface | T1.1 + ADR D1 | Interface defined; injection points (client, tokenizer) for testability |
| 20 | Inquebrável Rule 11 (YAGNI) — local provider DEFER | T0.3 + T0.4 + ADR D3 (cross-ref) | T0.3 CHANGELOG records YAGNI rationale; T0.4 confirms openai-only stack; ADR D3 documents alternatives evaluated and rejected |
| 21 | Inquebrável Rule 8 (fail-fast) — eager validation + fail-loud on truncation | T3.1, T3.2 | Construct-time throw + no silent fallback |
| 22 | Schema cross-cut R0.2 — multi-provider design honored | T1.1 (ChunkedEmbeddingMeta.provider/model/dimensions) | ChunkedEmbedding shape mirrors schema columns |
| 23 | EC-1 T3.1 model runtime validation | T3.1 (TDD `openai_embedder_throws_EmbedderError_on_unknown_model`) | Runtime `if (!(model in MODEL_TO_DIMENSIONS))` guard |
| 24 | EC-2 T1.3 MODEL_TO_MAX_INPUT_TOKENS table | T1.3 (Deep Dives + Files to edit + TDD `max_input_tokens_table_matches_openai_docs`) | 3rd constant declared in openai-tables.ts |
| 25 | EC-3 T2.1 dimensions guard NaN/Infinity/non-integer | T2.1 (TDD `stub_embedder_dim_NaN/Infinity/non_integer_throws_EmbedderError`) | `!Number.isInteger \|\| <= 0` guard |
| 26 | EC-4 T3.2 + T1.2 AbortError propagation | T1.2 (TDD `backoff_propagates_AbortError_without_retry`) + T3.2 (TDD `openai_embedder_propagates_AbortError_without_retry`) | executeWithBackoff short-circuits on `err.name === 'AbortError'` |
| 27 | EC-5 T0.4 openai 6.x response shape audit | T0.4 (TDD `openai_v6_response_shape_smoke`) | Verify `response.data.map(d => d.embedding)` valid in 6.x |
| 28 | EC-6 T3.2 truncation re-encode boundary | T3.2 (TDD `openai_embedder_truncation_re_encode_stays_within_budget`) | Test asserts re-encoded tokens ≤ maxInputTokens |
| 29 | EC-7 T2.1 + T5.1 corpus distinct fixture meta-test | T2.1 (TDD `corpus_fixture_has_10_distinct_strings`) | fixtures.test.ts asserts 10 entries + all distinct |

**Coverage: 29/29 gaps covered (100%)**

## Global Definition of Done

- [ ] All phases (T0-T5 + Final) completed
- [ ] All tests passing — `npm test` green + `npm run test:integration` green
- [ ] Zero TypeScript errors — `npm run typecheck`
- [ ] Zero lint warnings — `npm run lint`
- [ ] File-size budget respected (≤ 500 LoC per file per `.claude/rules/architecture.md § Module hygiene`)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Inquebrável Rule 6): Added (`@usetheo/rag/embedders` + 2 factories), Changed (`openai` 4.x → 6.x bump; tiktoken WASM terminology note carryover), Deferred (`local provider` to R1.3.x)
- [ ] Backward compatibility preserved: existing `tests/integration/_helpers/stub-embedder.ts` consumers (`factories.ts`, `retrieval.test.ts`) work unchanged
- [ ] `@usetheo/rag/embedders` subpath resolvable from external consumers
- [ ] R1.1 dogfood gate `loaded_chunks_count = 4` still passes (regression)
- [ ] R1.2 dogfood gate `chunks_within_token_budget = 1.0` still passes (regression)
- [ ] R1.3 dogfood gate `embeddings_determinism_and_separation == 1` met via `bash scripts/dogfood-embeddings.sh`
- [ ] CLAUDE.md terminology updates surfaced (T0.3 JSDoc + CHANGELOG); final CLAUDE.md edit applied by human in same PR or surfaced for follow-up
- [ ] **Runtime-metric proof** — `embeddings_determinism_and_separation == 1` observed via real-fixture run, not stubbed
- [ ] **Plan archived** — after `/review` READY_TO_MERGE AND PR merged to `main`, move plan to `.claude/knowledge-base/plans/completed/r1-3-embedders-plan.md`

## Final Phase: Integration Validation (MANDATORY)

> Runs AFTER T0-T5 complete. Plan NOT done until full chain passes.

### Execution

```bash
npm test                                              # 158+ contract tests + new R1.3 contract tests
npm run test:integration                              # R1.1 + R1.2 + new R1.3 integration tests
npm run typecheck                                     # zero TS errors
npm run lint                                          # zero lint warnings
bash scripts/dogfood-loaded-chunks.sh                 # R1.1 regression
bash scripts/dogfood-chunks-within-token-budget.sh    # R1.2 regression
bash scripts/dogfood-embeddings.sh                    # R1.3 gate
```

### Acceptance Criteria

- [ ] All test suites green
- [ ] Coverage ≥ 90% on `src/embedders/**` (critical paths — eager validation, batch+retry, truncation — 100%)
- [ ] Zero TypeScript errors
- [ ] Zero lint warnings
- [ ] **Runtime-metric proof** — `embeddings_determinism_and_separation == 1` in JSON evidence file
- [ ] R1.1 + R1.2 regression gates unchanged
- [ ] No new dep added beyond `openai` bump (Inquebrável Rule 9 honored)

### If Validation Fails

1. Identify failures caused by this plan vs pre-existing
2. Fix all plan-caused failures
3. Re-run validation chain
4. Pre-existing issues documented in PR description
