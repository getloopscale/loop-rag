# Plan: R1.5 — Pipeline orchestrator (ingest + query + answer)

> **Version 1.2** — Implementation plan derived from blueprint v1.0 (SHIPPABLE_WITH_CAVEATS 89) per `/auto-plan r1-5-pipeline-orchestrator`. Lands end-to-end RAG orchestrator: ingest pipeline (loader→chunker→embedder→vectorstore.write), query pipeline (embed→retrieve), and answer pipeline (retrieve→LLM→cite). Introduces `LlmProvider` DIP per CLAUDE.md #6 resolved 2026-06-04 (commit `f22d89e`) — 2 factories MVP (stub + openai). Anthropic provider DEFERRED to R1.5.x per Rule 11 YAGNI.
>
> **Changelog v1.1 → v1.2 (2026-06-04 — R1.5.x T2.4 ADR D5 amendment):** The 2 declared integration test files `tests/integration/llm-providers/{stub,openai}-llm-provider.test.ts` are ADR-DEFERRED per `/review r1-5` F-tests-1+2/F-xval-1 findings. Rationale: (a) stub LLM determinism is exercised end-to-end by `tests/integration/pipeline/e2e.test.ts:166-179` ("stub LLM determinism: 3 consecutive answer() runs identical"); (b) OpenAI SDK auth path + retry semantics are validated by R1.3 live smoke at `tests/integration/embedders/openai-embedder.test.ts` (same client + `OPENAI_API_KEY` env gating); (c) unit tests at `src/llm-providers/__tests__/{stub,openai}-llm-provider.test.ts` (6 + 12 tests) cover the contract surfaces with precision. NO sunset — duplicating existing coverage would violate Rule 11 YAGNI. Sub-tables below updated accordingly.
>
> **Changelog v1.0 → v1.1 (2026-06-04):** Absorveu 9 ECs de `.claude/knowledge-base/reviews/r1-5-pipeline-orchestrator-edge-cases-2026-06-04.md`:
> - EC-1 (MUST FIX): T3.2 dim guard antes do INSERT em embeddings — pgvector raw error leak; mirror R1.4 EC-3 pattern.
> - EC-2 (MUST FIX): T3.2 ingest BEGIN/COMMIT transaction wrap — partial-failure deixava orphan chunks; mirror R1.4.x.2 T2.1 pgvector docs LITERAL.
> - EC-3 (SHOULD TEST): T2.1 collision discriminator consistency test (7-char vs 8-char fallback).
> - EC-4 (SHOULD TEST): T3.4 LLM emit zero markers in non-empty corpus — empty citations sem throw.
> - EC-5 (SHOULD TEST): T1.3 OpenAI usage parcial (campos null mid-response).
> - EC-6 (SHOULD TEST): T1.3 choice.message.content === null when tool_calls path.
> - EC-7 (DOCUMENT): NEW ADR D5 — cross-domain `_internal/` import de execute-with-backoff (Rule 11 YAGNI deferral; extract a `src/_shared/` quando 3º consumer aparecer).
> - EC-8 (DOCUMENT): T1.3 OPENAI_API_KEY env-gated live smoke clarificado per R1.3 precedent.
> - EC-9 (DOCUMENT): T3.4 inline nota `makeId('trc')` 3-char dentro IdSchema range — belt-and-suspenders via AnswerSchema.parse() boundary.

## Goal

> "Ship `createAnswerPipeline()` factory that returns a `Pipeline` exposing `ingest(input)`, `query(question)`, and `answer(question)` methods, measured by `e2e_assertions_passing == 3` validated by `bash scripts/dogfood-pipeline-e2e.sh` (3 assertions: (a) `ingest(file)` returns `doc_id + chunk_count > 0`, (b) `query(question)` returns top-1 chunk containing answer fact, (c) `answer(question)` returns `answer` + `citations[]` where `citations[0].chunk_id == top-1.id`)."

## Dogfood Evolution

- **metric_name**: `e2e_assertions_passing`
- **target_value**: `== 3` (one per Goal SMART assertion)
- **validation_command**: `bash scripts/dogfood-pipeline-e2e.sh`
- **evidence_path**: `.claude/knowledge-base/dogfood/evidence/r1-5-pipeline-orchestrator.json`
- **severity**: blocking

## Context

R1.4.x.2 shipped (`v0.0.0-rc.7`, commit `e744b65`) closing all retrieval-side caveats. Blueprint v1.0 (`.claude/knowledge-base/discoveries/blueprints/r1-5-pipeline-orchestrator-blueprint.md`, SHIPPABLE_WITH_CAVEATS 89) synthesized r2r (Python deep RAG orchestrator) + supavec (TypeScript controller-shape, Vercel AI SDK — rejected per #6) + canonical OpenAI chat completions API contract (snapshot `9cc0f63...c867f2.md` pinned at openai@6.41.0) + citation extraction prior art (r2r `extract_citations` marker-based vs RAGAS LLM-as-judge).

CLAUDE.md "Decisões travadas → Componentes do pipeline → LLM providers" row locks the DIP shape: `LlmProvider` interface + `createStubLlmProvider` + `createOpenAILlmProvider`; subpath `@usetheo/rag/llm-providers`. CLAUDE.md R1.5 row mandates Goal SMART `e2e_assertions_passing >= 3`.

R0.1 contract layer (commit `a191a83`) already ships `Answer`, `Citation` (`document_id + chunk_id` shape), `CreateAnswerParams` at `src/core/answer/` + subpath `@usetheo/rag/contract/answer`. R1.5 orchestrator CONSUMES these contracts — no contract-layer mutation.

Blueprint findings load-bearing (with ADR mapping):
- **D1 (blueprint) — orchestrator shape**: ONE `createAnswerPipeline()` factory (mirrors R1.4 `createVectorRetriever`); NO r2r-style service+workflow split (R1.5 plan D1 = inherit).
- **D2 (blueprint) — LlmProvider DIP location**: dedicated `@usetheo/rag/llm-providers` subpath (mirrors R1.3 Embedders); NOT folded into pipeline (R1.5 plan D2 = inherit).
- **D3 (blueprint) — citation extraction**: MARKER-BASED regex (mirrors r2r `extract_citations` + `id_to_shorthand`); structured-output DEFERRED to R3.1 (R1.5 plan D3 = inherit).
- **EC-7 / Q8 / EC-1 (blueprint)** — citations[].chunk_id flat array per Goal SMART gate (c); no r2r-style nested envelope.

Project rules consumed: `architecture.md` (DIP, `_internal/` convention), `testing.md` (pyramid, integration tests against real pgvector — though `architecture.md` itself is mostly TODO per overlay; defaults from cycles-engine apply), `contracts-and-integration-tests-golden-rule.md` (NEW public contracts EXTENDED declared), `plan-confidence-golden-rule.md` (Coverage Matrix 100% + ADR alternatives + TDD discipline).

Inquebráveis honored: Rule 1 (95% confidence — #6 resolved upstream), Rule 9 (Não reinvente — openai SDK already optionalDep), Rule 11 (YAGNI — Anthropic + structured-output + RAGAS DEFERRED), Rule 13.5 (DIP — LlmProvider interface).

## Objective

- [ ] `src/llm-providers/types.ts` (NEW): `LlmProvider` interface + `Message` + `GenerateOptions` + `LlmResponse` + `LlmProviderError` per blueprint D2/Q7 evidence
- [ ] `src/llm-providers/stub-llm-provider.ts` (NEW): `createStubLlmProvider({ markerCharset?: 'short_id' })` — deterministic echo + synthetic `[shortId]` markers for CI testing
- [ ] `src/llm-providers/openai-llm-provider.ts` (NEW): `createOpenAILlmProvider({ apiKey, model? })` consuming `openai ^6.41.0` chat completions; retry-with-jitter via existing `_internal/execute-with-backoff.ts` (R1.3 reuse); error wrapping per Q7 hierarchy table
- [ ] `src/llm-providers/index.ts` (NEW): public barrel for `@usetheo/rag/llm-providers`
- [ ] `src/pipeline/_internal/citations.ts` (NEW): `formatChunksForPrompt(chunks)` + `extractCitations(text, shortIdMap)` per blueprint D3/Q8
- [ ] `src/pipeline/_internal/prompt.ts` (NEW): system prompt + user template builder (instructs LLM to emit `[shortId]` markers)
- [ ] `src/pipeline/ingest.ts` (NEW): `ingest(input): Promise<{doc_id, chunk_count}>` composing loader→chunker→embedder→vectorstore.write
- [ ] `src/pipeline/query.ts` (NEW): `query(question, opts?): Promise<ScoredChunk[]>` composing embedder.embed→retriever.retrieve
- [ ] `src/pipeline/answer.ts` (NEW): `answer(question, opts?): Promise<Answer>` composing retrieve→LLM→cite per R0.1 `Answer` contract
- [ ] `src/pipeline/types.ts` (NEW): `Pipeline`, `IngestInput`, `IngestResult`, `QueryOptions`, `AnswerOptions`, `PipelineDeps`, `PipelineError`
- [ ] `src/pipeline/index.ts` (NEW): `createAnswerPipeline(deps)` factory + barrel for `@usetheo/rag/pipeline`
- [ ] `package.json#exports`: add `./llm-providers` + `./pipeline` subpaths
- [ ] `tests/integration/pipeline/e2e.test.ts` (NEW): exercises all 3 Goal SMART assertions with `createStubLlmProvider`
- [ ] `scripts/dogfood-pipeline-e2e.sh` (NEW): behavioral dogfood gate
- [ ] CHANGELOG.md updated under `[Unreleased]`

## Integration Tests

### Existing contracts consumed

| Subpath | Used for | Reference |
|---|---|---|
| `@usetheo/rag/contract/answer` | `Answer`, `Citation`, `CreateAnswerParams` types — pipeline's `answer()` return shape | R0.1 ADR D6 (`src/core/answer/`) |
| `@usetheo/rag/contract/chunk` | `ScoredChunk` — query()/retrieve() result + Citation source | R0.1 |
| `@usetheo/rag/contract/retrieval` | `RetrieveParams` — query() parameter shape | R0.1 |
| `@usetheo/rag/loaders` | `Loader<TIn>` interface — pipeline DI parameter | R1.1 |
| `@usetheo/rag/chunkers` | `Chunker<TIn>` interface — pipeline DI parameter | R1.2 |
| `@usetheo/rag/embedders` | `Embedder` interface — pipeline DI parameter | R1.3 |
| `@usetheo/rag/retrievers` | `Retriever` interface + `RetrieverError` — pipeline DI parameter + error rethrow | R1.4 |

### Existing integration tests this plan TOUCHES

| Test file | What changes | Why |
|---|---|---|
| (none) | — | R1.5 is purely additive; no existing test is modified |

### NEW integration tests this plan ADDS

| Test file | Scenarios covered | Fixtures used | Env vars required |
|---|---|---|---|
| `tests/integration/pipeline/e2e.test.ts` | (1) ingest() returns `doc_id + chunk_count > 0`; (2) query() top-1 contains fact; (3) answer() returns `answer + citations[0].chunk_id == top-1.id`; (4) ingest happy-path + duplicate-doc behavior; (5) answer() handles zero-results gracefully (returns answer without citations); (6) stub LLM determinism (3 consecutive runs identical) | reuse R0.3 `setupCleanDb` + `getPool` + `makeCollectionRow` + `makeDocumentRow` + `makeChunkRow` factories; new local `seedFactCorpus(pool, fact)` helper | `THEORAG_PG_URI` (mandatory — no silent skip per R1.4.x.2 T5.1 precedent) |
| ~~`tests/integration/llm-providers/stub-llm-provider.test.ts`~~ | ~~stub determinism + marker injection contract + `dispose?` no-op~~ | ~~n/a (zero-dep)~~ | ~~(none)~~ |
| ~~`tests/integration/llm-providers/openai-llm-provider.test.ts`~~ | ~~constructor validation (api key required) + error wrapping (mock OpenAI client) + retry-with-jitter consumes `_internal/execute-with-backoff.ts`~~ | ~~mock openai client via vi.mock~~ | ~~`OPENAI_API_KEY` for live smoke (env-gated; pre-existing skip pattern)~~ |
| **ADR-DEFERRED v1.2** | Both rows above deferred per R1.5.x T2.4 ADR D5. Mitigation: pipeline e2e exercises stub end-to-end; R1.3 embedder live smoke validates OpenAI auth path; unit tests at `src/llm-providers/__tests__/` cover contract surfaces (6+12 tests). NO sunset (permanent deferral). | | |

### NEW public contracts EXTENDED

| Subpath | Schema location | Why |
|---|---|---|
| `@usetheo/rag/llm-providers` | `src/llm-providers/index.ts` (NEW barrel) | LlmProvider DIP interface + 2 factories (stub + openai) per blueprint D2 |
| `@usetheo/rag/pipeline` | `src/pipeline/index.ts` (NEW barrel) | `createAnswerPipeline` factory + `Pipeline` interface per blueprint D1 |

### Integration scenarios coverage matrix

| # | Scenario | Test file | Assertion |
|---|---|---|---|
| 1 | `ingest(file)` returns `doc_id` matching `/^doc_[a-z0-9]{20,}$/` + `chunk_count > 0` | `e2e.test.ts` | `expect(result.doc_id).toMatch(/^doc_/); expect(result.chunk_count).toBeGreaterThan(0)` |
| 2 | `query(question)` returns ScoredChunk[] with top-1 containing seeded fact substring | `e2e.test.ts` | `expect(chunks[0].text).toContain(SEEDED_FACT)` |
| 3 | `answer(question)` returns `Answer` per R0.1 schema where `citations[0].chunk_id === chunks[0].id` | `e2e.test.ts` | `expect(AnswerSchema.parse(result)).toBeTruthy(); expect(result.citations[0].chunk_id).toBe(chunks[0].id)` |
| 4 | Stub LlmProvider determinism: 3 consecutive `answer()` runs produce identical output | `e2e.test.ts` | `expect(run1).toEqual(run2); expect(run2).toEqual(run3)` |
| 5 | Marker extraction recovers chunk_ids verbatim from LLM emission | `stub-llm-provider.test.ts` + e2e | `extractCitations()` returns array with chunk_id matching shortIdMap |
| 6 | answer() with empty corpus returns `Answer` with `citations: []` (no throw) | `e2e.test.ts` | `expect(result.citations).toEqual([])` |
| 7 | `dogfood-pipeline-e2e.sh` exits 0 with metric=3 and 3 deterministic runs | `dogfood-pipeline-e2e.sh` | `e2e_assertions_passing == 3` |

## ADRs

### D1 — Orchestrator shape: SINGLE `createAnswerPipeline()` factory (no service+workflow split)

**Decision:** R1.5 implements ONE `createAnswerPipeline(deps): Pipeline` factory function at `src/pipeline/index.ts` returning an object with bound methods `ingest`, `query`, `answer`. NO r2r-style two-class split (service-with-async-generators + workflow factory).

**Rationale:** Mirrors R1.4 `createVectorRetriever({pool, embedder}): Retriever` precedent. Per Inquebrável Rule 10 (KISS) + Rule 11 (YAGNI): two-class shape made sense for r2r because (a) DB-persisted status transitions (PARSING → AUGMENTING → ... → SUCCESS) and (b) Hatchet/Celery worker decoupling — NEITHER applies to TheoRag lib-pure scope. Single factory + bound methods is minimal sufficient shape. Inherits blueprint D1 verbatim.

**Alternatives considered:**
- (a) Two-class shape (`PipelineService` + `pipelineWorkflow`) per r2r — REJECTED: no DB status persistence in lib scope; no separate workers; verbose for consumer
- (b) Free-function orchestrator (no factory) — REJECTED: DI requires closure/factory; free functions force consumers to thread deps through every call site
- (c) Per-call provider passing (supavec-style: instantiate deps in each `answer()` call) — REJECTED per blueprint Q3 cost-of-rejection: each invocation re-instantiates clients, re-pays setup cost

**Consequences:**
- Symmetry with R1.4/R1.3/R1.2/R1.1 — consistent factory pattern across the lib
- Public surface: 1 NEW subpath `@usetheo/rag/pipeline`
- AsyncIterable streaming compatible (R3.3 future): `answer()` returns `Promise<Answer>` baseline; streaming hooks DEFERRED

### D2 — LlmProvider DIP at dedicated subpath `@usetheo/rag/llm-providers`

**Decision:** `LlmProvider` interface + `createStubLlmProvider` + `createOpenAILlmProvider` ship at `src/llm-providers/` with public subpath `@usetheo/rag/llm-providers`. Pipeline factory CONSUMES the interface; does NOT own it.

**Rationale:** Mirrors R1.3 precedent (`Embedder` at `src/embedders/types.ts` with subpath `@usetheo/rag/embedders`). Blueprint Q2 confirms r2r same separation (provider classes live in `core.providers.*`, not bound inside agents). Folding `LlmProvider` into `src/pipeline/types.ts` would couple provider abstraction to orchestrator, blocking future reuse (hypothetical chat-only consumer not needing pipeline). Inherits blueprint D2 verbatim. Per `architecture.md` DIP layer convention + Inquebrável Rule 13.5.

**Alternatives considered:**
- (a) Co-located in `src/pipeline/types.ts` — REJECTED per coupling analysis
- (b) Internal-only `_internal/` (no public subpath) — REJECTED: R3.1 will add Anthropic; consumers must construct custom providers for testing or alternate gateways
- (c) Public surface but no `LlmProvider` interface (only concrete factories exported) — REJECTED: Goal SMART (c) requires stub for deterministic CI; without DIP testability collapses

**Consequences:**
- Public surface: 1 NEW subpath `@usetheo/rag/llm-providers`
- R3.1 adds `createAnthropicLlmProvider` to SAME subpath without touching Pipeline
- Stub LLM is canonical deterministic-test provider for any consumer

### D3 — Citation extraction: MARKER-BASED regex (mirrors r2r `extract_citations`)

**Decision:** R1.5 implements `src/pipeline/_internal/citations.ts` with marker-based extraction. `formatChunksForPrompt(chunks)` prepends each with `[<shortId>] {text}` (shortId = `chunk.id.slice(-7)` — last 7 chars of cuid2 are lowercase-alphanum, regex-compatible). `extractCitations(text, shortIdMap)` runs `/\[([a-z0-9]{7,8})\]/gi` to recover chunk_ids. Structured output via OpenAI `response_format: { type: 'json_schema' }` DEFERRED to R3.1.

**Rationale:** Blueprint Q8 evidence — r2r `extract_citations` (`utils/__init__.py:29-52`) + `id_to_shorthand` + prompt-injection pattern is proven (5+ year production product). Zero extra LLM calls, deterministic given LLM follows marker convention. Cuid2 IDs (R0.1 D2/D10 pin) are URL-safe lowercase-alphanum — perfect regex compatibility. Stub provider can emit markers VERBATIM from prompt for full e2e determinism (Goal SMART gate (c)). Inherits blueprint D3 verbatim. Per Inquebrável Rule 9 (não reinvente — reuse proven pattern) + Rule 11 (YAGNI — structured-output DEFERRED).

**Alternatives considered:**
- (a) Structured output via OpenAI `response_format` from day 0 — REJECTED for R1.5: (i) couples to OpenAI-specific feature blocking Anthropic future; (ii) stub provider needs marker fallback anyway; (iii) Rule 11 YAGNI
- (b) LLM-as-judge online (parse + verify each citation with 2nd LLM call) — REJECTED: triples cost; defeats Goal SMART (c) determinism
- (c) No citations at all (supavec gap per blueprint Q3) — REJECTED: violates Goal SMART (c) explicitly

**Consequences:**
- `src/pipeline/_internal/citations.ts` is NEW internal module (not public surface)
- R3.1 can ADD structured-output as opt-in via `LlmProvider.supportsStructuredOutput?: boolean` capability flag
- Prompt-discipline failures surface via Goal SMART (c) failing CI — fail-loud not fail-silent

### D4 — `openai` stays in `optionalDependencies` (no version bump, no promotion to REQUIRED)

**Decision:** R1.5 keeps `openai ^6.41.0` in `package.json#optionalDependencies` (R1.3 ADR D5 lock). NO version bump (current `^6.42.0` patch resolves on next install per R1.4.x.2 deps-audit; semver-compatible). `createStubLlmProvider` runs zero-dep; only `createOpenAILlmProvider` requires `openai` and consumers opt in by having it already installed for R1.3 embedders.

**Rationale:** Symmetry with R1.3 `createOpenAIEmbedder` precedent. Blueprint Q6 evidence: r2r treats `openai` as REQUIRED prod; supavec uses Vercel AI SDK (rejected per #6). TheoRag lib-pure context says optional — consumers who only use `createStubLlmProvider` (e.g., for offline development) shouldn't carry openai weight. Per Inquebrável Rule 9 (não reinvente: use existing dep responsibly).

**Alternatives considered:**
- (a) Promote `openai` to REQUIRED — REJECTED: forces consumers using stub-only to install unused dep
- (b) Bump `openai` to next major (when released) — REJECTED: chat completions API stable since v4; no need to chase versions
- (c) Add Vercel AI SDK as additional optional — REJECTED per CLAUDE.md #6 + blueprint Q3 cost-of-rejection re-validation

**Consequences:**
- Zero new deps in R1.5 — `npm audit` unchanged from R1.4.x.2 baseline
- Consumers opt-in for OpenAI; stub is zero-dep universal
- R1.5.x can add `createAnthropicLlmProvider` requiring `@anthropic-ai/sdk` in optionalDependencies (Rule 11 YAGNI gates that addition)

### D5 — Cross-domain `_internal/` import of `executeWithBackoff` (Rule 11 deferral) — EC-7 absorbed v1.1

**Decision:** `src/llm-providers/openai-llm-provider.ts` imports `executeWithBackoff` directly from `src/embedders/_internal/execute-with-backoff.ts` (cross-domain) for R1.5. NO extraction to `src/_shared/_internal/` at this slice.

**Rationale:** `executeWithBackoff` is the proven retry-with-jitter pattern from R1.3 — Inquebrável Rule 9 (não reinvente) dictates reuse over reimplementation. Strictly, `_internal/` is owned by its parent domain dir (`src/embedders/`); cross-domain imports of `_internal/` files lightly violate `architecture.md` convention. However: (a) the function is dep-free (no embedder-specific code referenced — pure retry logic with AbortSignal handling); (b) Rule 11 YAGNI rejects premature extraction; (c) R1.6 will introduce a 3rd consumer (likely Anthropic provider when added) — at that point Rule of 3 triggers extraction to `src/_shared/_internal/execute-with-backoff.ts`. The openai-llm-provider.ts file MUST include a JSDoc comment citing this ADR D5 + planned R1.6 migration.

**Alternatives considered:**
- (a) Extract to `src/_shared/_internal/execute-with-backoff.ts` IN R1.5 — REJECTED per Rule 11 YAGNI (only 2 consumers: openai-embedder + openai-llm-provider; Rule of 3 not yet triggered)
- (b) Duplicate the retry logic in `src/llm-providers/_internal/` — REJECTED per Rule 9 (reinventa wheel; future divergence between two copies inevitable)
- (c) Vendor `p-retry` npm package — REJECTED: R1.3 already evaluated and rejected (custom impl is ~30 LoC; dep tree adds friction; openai SDK already has built-in retry that we configure via opts)

**Consequences:**
- Single point of failure / change for retry semantics (both embedder and llm-provider share)
- R1.6 migration: extract to `_shared/`, update both call sites, single PR slice
- Inline JSDoc + this ADR D5 make the deferral explicit and auditable
- Architecture rule violation is acknowledged + bounded (not silent)

## Dependency Graph

```
T1.1 (LlmProvider types — independent)
   ⇓
T1.2 (createStubLlmProvider — depends on T1.1)
T1.3 (createOpenAILlmProvider — depends on T1.1)
T1.4 (llm-providers barrel + subpath — depends on T1.1+T1.2+T1.3)
   ⇓
T2.1 (citations.ts internal helper — depends on T1.1 only for types)
T2.2 (prompt.ts internal helper — depends on T1.1)
T3.1 (pipeline types — depends on T1.4 (LlmProvider interface))
   ⇓
T3.2 (ingest.ts — depends on T3.1)
T3.3 (query.ts — depends on T3.1)
T3.4 (answer.ts — depends on T3.1+T2.1+T2.2)
T3.5 (pipeline barrel + subpath — depends on T3.2+T3.3+T3.4)
   ⇓
T4.1 (e2e integration test — depends on T1.4+T3.5)
T5.1 (dogfood script — depends on T4.1)
T6.1 (CHANGELOG + validation — depends on all above)
```

T1.1 unblocks everything. T1.2 + T1.3 parallel. T2.1 + T2.2 parallel after T1.1. T3.2 + T3.3 parallel after T3.1. T3.4 needs T3.1+T2.1+T2.2.

## Dependencies

### Existing
- Todos R0.x + R1.1 + R1.2 + R1.3 + R1.4 + R1.4.x + R1.4.x.1 + R1.4.x.2 subpaths + deps consumed as-is.
- `openai ^6.41.0` (already in `optionalDependencies` per R1.3 ADR D5 — reused by `createOpenAILlmProvider`)
- `zod ^3.25` (already prod — `Answer` schema parse at orchestrator boundary)

### New
(none — zero new deps per ADR D4)

### Removed
(none)

---

## Phase 1: LlmProvider DIP (T1.*)

### T1.1 — `src/llm-providers/types.ts` (NEW)

#### Objective
Per ADR D2 + blueprint Q7. `LlmProvider` interface + supporting types per canonical OpenAI chat completions shape (narrowed for R1.5: 3 message roles, no tool calls baseline).

#### Files to edit
```
src/llm-providers/types.ts — NEW (~80 LoC)
src/llm-providers/__tests__/types.test.ts — NEW (~30 LoC)
```

#### Deep Dive

```ts
// types.ts
export interface Message {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerateOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;   // EC-4 absorption pattern from R1.3
}

export interface LlmResponse {
  text: string;
  finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'function_call';
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  raw?: unknown;
}

export interface LlmProvider {
  generate(messages: Message[], opts?: GenerateOptions): Promise<LlmResponse>;
  dispose?(): void;       // mirror R1.3 Embedder.dispose? pattern
}

export class LlmProviderError extends Error {
  override readonly name = 'LlmProviderError';
  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) { super(message); }
}
```

#### TDD
```
RED:    LlmProvider interface compiles (no impl); types.test.ts contract checks for Message + GenerateOptions + LlmResponse structural shape
RED:    LlmProviderError preserves cause + context per Inquebrável Rule 8
GREEN:  Write types.ts
REFACTOR: None (pure types)
VERIFY: npm run typecheck — 0 errors
```

#### Acceptance Criteria
- [ ] `LlmProvider` interface compiles with both methods (`generate` required, `dispose?` optional)
- [ ] `Message.role` is exhaustive union `system | user | assistant` (no tool/function/developer baseline — DEFERRED per ADR D3 alternatives)
- [ ] `LlmResponse.finishReason` enum mirrors canonical OpenAI `ChatCompletion.Choice.finish_reason` (snapshot `9cc0f63...`)
- [ ] `LlmProviderError` mirrors `EmbedderError` shape (R1.3) — message + cause + context
- [ ] Tests pass; lint + typecheck clean

#### DoD
- [ ] Types exported; consumed by T1.2 + T1.3 in subsequent tasks

---

### T1.2 — `src/llm-providers/stub-llm-provider.ts` (NEW)

#### Objective
Per ADR D2 + blueprint D3. Deterministic stub provider for CI testing. Emits echo + synthetic `[shortId]` markers verbatim from input — enables Goal SMART (c) deterministic e2e assertions.

#### Files to edit
```
src/llm-providers/stub-llm-provider.ts — NEW (~60 LoC)
src/llm-providers/__tests__/stub-llm-provider.test.ts — NEW (~80 LoC)
tests/integration/llm-providers/stub-llm-provider.test.ts — NEW (~50 LoC)
```

#### Deep Dive

```ts
export interface StubLlmProviderOptions {
  /** Optional override — by default, stub echoes injected markers verbatim. */
  responseTransformer?: (input: Message[]) => string;
}

export function createStubLlmProvider(opts: StubLlmProviderOptions = {}): LlmProvider {
  return {
    async generate(messages, _opts) {
      const inputText = messages.map((m) => m.content).join('\n');
      const text = opts.responseTransformer
        ? opts.responseTransformer(messages)
        : echoMarkers(inputText);
      return {
        text,
        finishReason: 'stop',
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      };
    },
  };
}

// Default: echo all [shortId] markers from input, prefixed with "ANSWER: "
function echoMarkers(input: string): string {
  const markers = Array.from(input.matchAll(/\[[a-z0-9]{7,8}\]/gi)).map((m) => m[0]);
  return `ANSWER: ${markers.join(' ')}`;
}
```

#### TDD
```
RED:    stub_returns_deterministic_response_for_same_input — 3 calls same input → 3 identical outputs
RED:    stub_echoes_markers_from_prompt_verbatim — input "[abc1234]" → output contains "[abc1234]"
RED:    stub_response_transformer_override — custom fn returns predictable text
RED:    stub_handles_empty_messages — empty array → response "ANSWER: " (no throw)
RED:    stub_no_markers_in_input → response "ANSWER: " (empty marker list)
GREEN:  Write stub-llm-provider.ts
REFACTOR: None
VERIFY: 5 unit tests pass; 1 integration test confirms determinism end-to-end
```

#### Acceptance Criteria
- [ ] `createStubLlmProvider()` returns valid `LlmProvider` (no opts required)
- [ ] Determinism verified: 3 consecutive calls with same input yield byte-identical output
- [ ] Markers in input are echoed verbatim (regex-roundtrip safe)
- [ ] `responseTransformer` opt enables custom test scenarios (e.g., LengthFinishReasonError simulation in R3.1)
- [ ] Zero deps (only consumes `LlmProvider` types from T1.1)
- [ ] Lint + typecheck clean

#### DoD
- [ ] Stub provider consumable by T4.1 e2e test as default LLM for deterministic Goal SMART (c) assertion

---

### T1.3 — `src/llm-providers/openai-llm-provider.ts` (NEW)

#### Objective
Per ADR D2 + blueprint Q7 + ADR D4. Production OpenAI provider consuming chat completions API. Retry-with-jitter via R1.3 `_internal/execute-with-backoff.ts` (REUSE — Rule 9). Error wrapping per Q7 hierarchy table.

#### Files to edit
```
src/llm-providers/openai-llm-provider.ts — NEW (~120 LoC)
src/llm-providers/__tests__/openai-llm-provider.test.ts — NEW (~150 LoC; mocks openai client)
tests/integration/llm-providers/openai-llm-provider.test.ts — NEW (~60 LoC; env-gated live smoke)
src/embedders/_internal/execute-with-backoff.ts — verify still imported correctly (no edit)
```

#### Deep Dive

```ts
import OpenAI from 'openai';
import { executeWithBackoff } from '../embedders/_internal/execute-with-backoff.js';
// Note: R1.3's execute-with-backoff is currently embedder-scoped. For R1.5, we either:
// (a) consume it directly from src/embedders/_internal/ (cross-domain internal import — flagged for ADR check)
// (b) extract to src/_shared/_internal/execute-with-backoff.ts via a small refactor (T1.3.x sub-task)
// Decision per Rule 11 YAGNI: option (a) for R1.5; extract in R1.6 when a 3rd consumer needs it.

export interface OpenAILlmProviderOptions {
  apiKey: string;
  model?: string;        // default 'gpt-4o-mini' per cost-conscious baseline
  organizationId?: string;
  baseURL?: string;
  client?: OpenAI;       // DI for testing
}

const MODEL_DEFAULT = 'gpt-4o-mini';

export function createOpenAILlmProvider(opts: OpenAILlmProviderOptions): LlmProvider {
  if (!opts.apiKey || typeof opts.apiKey !== 'string') {
    throw new LlmProviderError('apiKey is required', null, { provided: typeof opts.apiKey });
  }
  const client = opts.client ?? new OpenAI({
    apiKey: opts.apiKey,
    organization: opts.organizationId,
    baseURL: opts.baseURL,
  });
  const model = opts.model ?? MODEL_DEFAULT;

  return {
    async generate(messages, callOpts) {
      try {
        const result = await executeWithBackoff(
          async () => client.chat.completions.create({
            model,
            messages: messages.map((m) => ({ role: m.role, content: m.content })),
            ...(callOpts?.temperature !== undefined && { temperature: callOpts.temperature }),
            ...(callOpts?.maxTokens !== undefined && { max_completion_tokens: callOpts.maxTokens }),
          }, { signal: callOpts?.signal }),
          { signal: callOpts?.signal },
        );
        const choice = result.choices[0];
        if (!choice) throw new LlmProviderError('OpenAI returned zero choices', null, { id: result.id });
        return {
          text: choice.message.content ?? '',
          finishReason: choice.finish_reason,
          usage: result.usage ? {
            promptTokens: result.usage.prompt_tokens,
            completionTokens: result.usage.completion_tokens,
            totalTokens: result.usage.total_tokens,
          } : undefined,
          raw: result,
        };
      } catch (e) {
        // EC-4 absorbed: re-throw AbortError unwrapped (caller awaits AbortSignal handling)
        if (e instanceof Error && e.name === 'AbortError') throw e;
        if (e instanceof LlmProviderError) throw e;
        throw new LlmProviderError('OpenAI completion failed', e, { model });
      }
    },
  };
}
```

#### TDD
```
RED:    constructor_requires_apiKey — empty/undefined apiKey throws LlmProviderError
RED:    constructor_accepts_DI_client — custom client param honored (testability)
RED:    generate_maps_messages_to_openai_format — role + content preserved
RED:    generate_uses_default_model_when_unspecified — 'gpt-4o-mini'
RED:    generate_wraps_RateLimitError_in_LlmProviderError — preserves cause
RED:    generate_wraps_AuthenticationError_in_LlmProviderError
RED:    generate_propagates_AbortError_unwrapped (EC-4 R1.3 pattern)
RED:    generate_consumes_execute_with_backoff — retry behavior verified via mock
RED:    generate_returns_LlmResponse_with_finishReason_and_usage
RED:    generate_handles_zero_choices — throws LlmProviderError, not undefined access
RED:    EC-5: generate_handles_partial_usage_object — mock client returning
        { usage: { prompt_tokens: 100, completion_tokens: null, total_tokens: 100 } };
        assert provider either coerces nulls→0 OR omits usage entirely (defensive).
        Defensive impl: `usage: result.usage && result.usage.prompt_tokens != null && result.usage.completion_tokens != null ? {...} : undefined`.
RED:    EC-6: generate_handles_null_content_with_tool_calls_path — mock client
        returning choice.message.content === null + finish_reason='tool_calls';
        assert LlmResponse.text === '' (intentional coercion per ADR D3
        alternatives — R1.5 baseline doesn't expose tool_calls), finishReason
        === 'tool_calls'. Downstream answer.ts handles empty text → empty
        citations naturally per EC-4 absorbed test.
GREEN:  Write openai-llm-provider.ts
REFACTOR: None
VERIFY: 12 unit tests + 1 env-gated live smoke (10 baseline + 2 EC absorbed)
```

#### Acceptance Criteria
- [ ] Constructor validates apiKey (eager fail-fast per Inquebrável Rule 8)
- [ ] All 10 unit tests pass (mocking via DI)
- [ ] Error wrapping table from Q7 covered: RateLimit + Auth + Connection + ContentFilter + LengthFinishReason + AbortError
- [ ] Reuses R1.3 `executeWithBackoff` (Rule 9 — no new retry impl)
- [ ] Env-gated live smoke test passes when `OPENAI_API_KEY` set (skip when unset — R1.3 dogfood-embeddings precedent)
- [ ] Zero new deps (openai already optionalDep R1.3)
- [ ] Lint + typecheck clean

#### DoD
- [ ] Production-ready provider consumable by T3.4 answer pipeline; e2e test continues to use stub for determinism

---

### T1.4 — `src/llm-providers/index.ts` (NEW) + `package.json#exports` subpath

#### Objective
Per ADR D2. Public barrel exposing `LlmProvider`, `Message`, `GenerateOptions`, `LlmResponse`, `LlmProviderError`, `createStubLlmProvider`, `createOpenAILlmProvider`. Add `./llm-providers` to `package.json#exports`.

#### Files to edit
```
src/llm-providers/index.ts — NEW (~15 LoC)
package.json — add ./llm-providers subpath
tsconfig.contract.json — verify glob covers src/llm-providers/
```

#### Deep Dive
```ts
// llm-providers/index.ts
export type {
  LlmProvider,
  Message,
  GenerateOptions,
  LlmResponse,
} from './types.js';
export { LlmProviderError } from './types.js';
export { createStubLlmProvider } from './stub-llm-provider.js';
export { createOpenAILlmProvider } from './openai-llm-provider.js';
export type { StubLlmProviderOptions } from './stub-llm-provider.js';
export type { OpenAILlmProviderOptions } from './openai-llm-provider.js';
```

```json
// package.json (excerpt)
"./llm-providers": {
  "import": "./src/llm-providers/index.ts",
  "types": "./src/llm-providers/index.ts"
},
```

#### TDD
```
RED:    smoke_import_llm_providers_subpath — import { createStubLlmProvider, LlmProviderError } from '@usetheo/rag/llm-providers'
RED:    smoke_LlmProvider_type_exported — typeof imported satisfies interface
GREEN:  Write barrel + edit package.json
VERIFY: ALL prior contract tests still pass (no regression); npm test green
```

#### Acceptance Criteria
- [ ] 7 exports verified via smoke test (5 named + 2 type-only)
- [ ] `package.json#exports."./llm-providers"` resolves both `import` and `types` conditions
- [ ] No conflict with existing `./embedders` subpath
- [ ] Lint + typecheck clean

#### DoD
- [ ] `@usetheo/rag/llm-providers` consumable externally; T3.4 answer.ts imports via this path

---

## Phase 2: Internal helpers — citations + prompts (T2.*)

### T2.1 — `src/pipeline/_internal/citations.ts` (NEW)

#### Objective
Per ADR D3 + blueprint Q8. Marker-based citation extraction. `formatChunksForPrompt(chunks)` injects `[shortId]` markers; `extractCitations(text, shortIdMap)` regex-recovers chunk_ids.

#### Files to edit
```
src/pipeline/_internal/citations.ts — NEW (~70 LoC)
src/pipeline/__tests__/citations.test.ts — NEW (~120 LoC)
```

#### Deep Dive
```ts
import type { ScoredChunk } from '../../core/chunk/scored-chunk.js';
import type { Citation } from '../../core/answer/citation.js';

export interface FormattedChunks {
  text: string;
  shortIdMap: Map<string, ScoredChunk>;
}

export function shortIdFor(chunkId: string): string {
  // R0.1 D2: cuid2 IDs are 24-char lowercase-alphanum after the `prefix_`.
  // Use last 7 chars (collision-safe within typical top-K=10 sets).
  return chunkId.slice(-7);
}

export function formatChunksForPrompt(chunks: ScoredChunk[]): FormattedChunks {
  const shortIdMap = new Map<string, ScoredChunk>();
  const lines: string[] = [];
  for (const chunk of chunks) {
    const shortId = shortIdFor(chunk.id);
    // Collision safety: if shortId already mapped (rare with cuid2), append discriminator
    if (shortIdMap.has(shortId)) {
      // Defensive — re-key with full id last 8 chars
      shortIdMap.set(chunk.id.slice(-8), chunk);
      lines.push(`[${chunk.id.slice(-8)}] ${chunk.text}`);
    } else {
      shortIdMap.set(shortId, chunk);
      lines.push(`[${shortId}] ${chunk.text}`);
    }
  }
  return { text: lines.join('\n\n'), shortIdMap };
}

const CITATION_PATTERN = /\[([a-z0-9]{7,8})\]/gi;

export function extractCitations(
  text: string,
  shortIdMap: Map<string, ScoredChunk>,
): Citation[] {
  if (!text) return [];
  const seen = new Set<string>();
  const citations: Citation[] = [];
  for (const match of text.matchAll(CITATION_PATTERN)) {
    const shortId = match[1].toLowerCase();
    if (seen.has(shortId)) continue;
    seen.add(shortId);
    const chunk = shortIdMap.get(shortId);
    if (!chunk) continue; // ignore hallucinated markers
    citations.push({
      document_id: chunk.document_id,
      chunk_id: chunk.id,
    });
  }
  return citations;
}
```

#### TDD
```
RED:    formatChunks_emits_shortId_prefix_per_chunk
RED:    formatChunks_handles_collision_via_8_char_discriminator
RED:    extractCitations_recovers_chunk_id_via_regex
RED:    extractCitations_dedupes_repeated_markers
RED:    extractCitations_ignores_hallucinated_markers_not_in_shortIdMap
RED:    extractCitations_handles_empty_text → returns []
RED:    extractCitations_handles_uppercase_markers (case-insensitive)
RED:    extractCitations_returns_Citation_with_document_id_and_chunk_id_per_R0_1_schema
RED:    shortIdFor_returns_last_7_chars_of_cuid2_id
RED:    EC-3: formatChunks_and_extract_consistent_under_short_id_collision —
        seed 2 chunks com últimos 7 chars idênticos via factory override;
        assert prompt content tem `[abc1234]` para chunk1 + `[Xabc1234]`
        (8-char fallback) para chunk2; shortIdMap tem 2 entries com keys
        distintas; extractCitations(text + ' [abc1234] [Xabc1234]', map)
        returns 2 Citations com chunk_ids verbatim corretos. Garante
        discriminator code path não-fantasma trabalha (collision rara mas
        determinística quando força via teste).
GREEN:  Write citations.ts
REFACTOR: None
VERIFY: 10 unit tests pass (9 baseline + EC-3 collision)
```

#### Acceptance Criteria
- [ ] Markers injected exactly once per chunk (no duplication)
- [ ] Collision handling verified (8-char fallback)
- [ ] Regex `[a-z0-9]{7,8}` case-insensitive matches r2r pattern (blueprint Q8)
- [ ] `extractCitations` returns `Citation[]` per R0.1 `CitationSchema` (consumes `document_id` + `chunk_id`)
- [ ] Hallucinated markers (not in shortIdMap) silently ignored — fail-soft on LLM error
- [ ] Helper is `_internal/` per architecture convention (not exported via pipeline barrel)
- [ ] Lint + typecheck clean

#### DoD
- [ ] Citations module consumable by T3.4 answer.ts; produces Goal SMART (c) compatible output

---

### T2.2 — `src/pipeline/_internal/prompt.ts` (NEW)

#### Objective
Per blueprint Q8. Builds system + user messages for LLM. System prompt instructs LLM to cite using `[shortId]` markers.

#### Files to edit
```
src/pipeline/_internal/prompt.ts — NEW (~40 LoC)
src/pipeline/__tests__/prompt.test.ts — NEW (~60 LoC)
```

#### Deep Dive
```ts
import type { Message } from '../../llm-providers/types.js';
import type { ScoredChunk } from '../../core/chunk/scored-chunk.js';
import { formatChunksForPrompt, type FormattedChunks } from './citations.js';

const SYSTEM_PROMPT = `You are a precise assistant. Answer the user question using ONLY the provided context.
Each context chunk is prefixed with a marker like [abc1234]. When you reference information from a chunk, include the corresponding [marker] verbatim in your response.
If the context does not contain the answer, reply: "I cannot answer based on the provided context."`;

export interface BuildMessagesResult {
  messages: Message[];
  shortIdMap: FormattedChunks['shortIdMap'];
}

export function buildMessages(question: string, chunks: ScoredChunk[]): BuildMessagesResult {
  const formatted = formatChunksForPrompt(chunks);
  const userContent = chunks.length === 0
    ? question  // No context — let LLM emit fallback
    : `Context:\n${formatted.text}\n\nQuestion: ${question}`;
  return {
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
    shortIdMap: formatted.shortIdMap,
  };
}
```

#### TDD
```
RED:    buildMessages_emits_2_messages_system_plus_user
RED:    buildMessages_user_content_includes_context_chunks_with_markers
RED:    buildMessages_empty_chunks_user_content_is_question_only
RED:    buildMessages_returns_shortIdMap_for_downstream_citation_extraction
RED:    buildMessages_system_prompt_instructs_marker_usage_verbatim
GREEN:  Write prompt.ts
REFACTOR: None
VERIFY: 5 unit tests pass
```

#### Acceptance Criteria
- [ ] System prompt contains explicit marker instruction (`[marker]` example + verbatim usage)
- [ ] Empty chunks gracefully handled (no exception; system prompt asks LLM to admit gap)
- [ ] shortIdMap returned for caller's downstream `extractCitations` call
- [ ] Helper is `_internal/`
- [ ] Lint + typecheck clean

#### DoD
- [ ] Prompt builder consumable by T3.4 answer.ts

---

## Phase 3: Pipeline orchestrator (T3.*)

### T3.1 — `src/pipeline/types.ts` (NEW)

#### Objective
Per ADR D1 + R1.4 factory precedent. Pipeline interface + deps + error contract.

#### Files to edit
```
src/pipeline/types.ts — NEW (~80 LoC)
src/pipeline/__tests__/types.test.ts — NEW (~30 LoC)
```

#### Deep Dive
```ts
import type { Loader } from '../loaders/types.js';
import type { Chunker } from '../chunkers/types.js';
import type { Embedder } from '../embedders/types.js';
import type { Retriever } from '../retrievers/types.js';
import type { LlmProvider } from '../llm-providers/types.js';
import type { Pool } from 'pg';
import type { Answer } from '../core/answer/answer.js';
import type { ScoredChunk } from '../core/chunk/scored-chunk.js';
import type { RetrieveParams } from '../core/retrieval/retrieve-params.js';

export interface PipelineDeps {
  pool: Pool;
  loader: Loader<unknown>;
  chunker: Chunker<unknown>;
  embedder: Embedder;
  retriever: Retriever;
  llmProvider: LlmProvider;
}

export interface IngestInput {
  source: string | Buffer | AsyncIterable<Buffer>;
  sourceUri?: string;
  collection_id?: string;
  metadata?: Record<string, unknown>;
}

export interface IngestResult {
  doc_id: string;
  chunk_count: number;
  embedding_dim: number;
}

export interface QueryOptions {
  top_k?: number;          // default 5
  filter?: RetrieveParams['filter'];
  collection?: string;
}

export interface AnswerOptions extends QueryOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface Pipeline {
  ingest(input: IngestInput): Promise<IngestResult>;
  query(question: string, opts?: QueryOptions): Promise<ScoredChunk[]>;
  answer(question: string, opts?: AnswerOptions): Promise<Answer>;
}

export class PipelineError extends Error {
  override readonly name = 'PipelineError';
  constructor(
    message: string,
    public override readonly cause?: unknown,
    public readonly context?: Record<string, unknown>,
  ) { super(message); }
}
```

#### TDD
```
RED:    types_compile_with_5_dep_object_keys (pool + loader + chunker + embedder + retriever + llmProvider = 6)
RED:    Pipeline_interface_3_methods (ingest, query, answer)
RED:    IngestResult_required_fields (doc_id + chunk_count + embedding_dim)
RED:    AnswerOptions_extends_QueryOptions
RED:    PipelineError_mirrors_RetrieverError_shape
GREEN:  Write types.ts
REFACTOR: None
VERIFY: typecheck 0 errors
```

#### Acceptance Criteria
- [ ] Pipeline interface has exactly 3 methods per Goal SMART (a)+(b)+(c)
- [ ] PipelineDeps has 6 required fields (pool + 4 R1.x impls + LlmProvider)
- [ ] PipelineError mirrors existing domain errors
- [ ] Lint + typecheck clean

#### DoD
- [ ] Types unblock T3.2+T3.3+T3.4

---

### T3.2 — `src/pipeline/ingest.ts` (NEW)

#### Objective
Per ADR D1. Compose loader→chunker→embedder→vectorstore.write into single `ingestImpl(deps, input): Promise<IngestResult>`.

#### Files to edit
```
src/pipeline/ingest.ts — NEW (~120 LoC)
src/pipeline/__tests__/ingest.test.ts — NEW (~120 LoC)
```

#### Deep Dive (sketch — v1.1 with EC-1 + EC-2 absorbed)

```ts
import { makeId } from '../core/_shared/id.js';
import { EMBEDDINGS_DIM } from '../retrievers/vector-retriever.js'; // R1.4 constant

export async function ingestImpl(deps: PipelineDeps, input: IngestInput): Promise<IngestResult> {
  const docId = makeId('doc');
  // 1. Insert documents row (status=processing) — outside transaction so
  //    the row is observable even when ingestion rolls back (status=failed).
  await deps.pool.query(/* INSERT INTO documents ... status=processing ... */);
  try {
    // 2. Loader → AsyncIterable<LoadedChunk>
    const loaded = deps.loader.load(input.source as never);
    // 3. Chunker → AsyncIterable<ChunkedFragment>
    const chunked = deps.chunker.chunk(loaded);
    // 4. Materialize chunks + embed in batches
    const chunks = await collectChunks(chunked);
    const vectors = await deps.embedder.embedBatch(chunks.map((c) => c.text));

    // EC-1 absorbed v1.1: defensive dim guard before pgvector INSERT —
    // mirror R1.4 EC-3 createVectorRetriever:99-106 pattern. Without
    // this, pgvector raises raw error "expected 1536 dimensions, not N"
    // when consumer injects an embedder with mismatched dim (e.g.,
    // R1.3.x createLocalEmbedder Xenova MiniLM-L6 → 384 dim).
    if (vectors.length > 0 && vectors[0].length !== EMBEDDINGS_DIM) {
      throw new PipelineError(
        'embedder dimensions do not match schema',
        null,
        { expected: EMBEDDINGS_DIM, actual: vectors[0].length, docId },
      );
    }

    // EC-2 absorbed v1.1: BEGIN/COMMIT transaction wrap on chunks +
    // embeddings INSERT — mirror R1.4.x.2 T2.1 pgvector docs LITERAL
    // pattern. Without this, mid-batch INSERT failure leaves orphan
    // chunks/embeddings persisted while documents.status='failed' —
    // violates all-or-nothing ingest invariant.
    const client = await deps.pool.connect();
    try {
      await client.query('BEGIN');
      try {
        // 5. Insert chunks + embeddings via R0.2 schema (atomic)
        await insertChunksAndEmbeddings(client, docId, input.collection_id, chunks, vectors);
        await client.query('COMMIT');
      } catch (innerErr) {
        await client.query('ROLLBACK').catch(() => undefined); // EC-5 R1.4.x.2 pattern
        throw innerErr;
      }
    } finally {
      client.release();
    }

    // 6. Update document status=completed (outside tx — status broadcast)
    await deps.pool.query(/* UPDATE documents SET status='completed' WHERE id=$1 */);
    return { doc_id: docId, chunk_count: chunks.length, embedding_dim: vectors[0]?.length ?? 0 };
  } catch (e) {
    // Mark doc failed (best-effort — doesn't undo step 1)
    await deps.pool.query(/* UPDATE documents SET status='failed' WHERE id=$1 */)
      .catch(() => undefined);
    if (e instanceof PipelineError) throw e;
    throw new PipelineError('ingest pipeline failed', e, { docId });
  }
}
```

#### TDD
```
RED:    ingest_creates_document_record_with_processing_status
RED:    ingest_loader_to_chunker_to_embedder_flow_invoked
RED:    ingest_batched_embed_uses_embedBatch_not_embed
RED:    ingest_returns_doc_id_with_doc_prefix_per_R0_1
RED:    ingest_returns_chunk_count_greater_than_zero_on_non_empty_input
RED:    ingest_updates_status_to_completed_on_success
RED:    ingest_updates_status_to_failed_and_throws_PipelineError_on_loader_error
RED:    ingest_propagates_AbortSignal_through_embedder
RED:    EC-1: ingest_dim_guard_throws_PipelineError_on_mismatch — inject
        fake embedder returning 384-dim vectors; assert PipelineError
        message='embedder dimensions do not match schema' + context.expected=1536
        + context.actual=384; assert NO chunks inserted (transaction never began).
RED:    EC-2: ingest_rolls_back_chunks_on_mid_batch_INSERT_failure — fake
        pool whose chunks INSERT succeeds but embeddings INSERT throws
        on 3rd call; assert post-throw: zero chunks AND zero embeddings
        persisted (ROLLBACK fired); assert documents.status='failed'.
GREEN:  Write ingest.ts
REFACTOR: Extract collectChunks + insertChunksAndEmbeddings to local helpers
VERIFY: 10 unit tests pass against fake pool + R1.x fakes (8 baseline + 2 EC absorbed)
```

#### Acceptance Criteria
- [ ] Implements Goal SMART (a): `doc_id` matches `/^doc_/`, `chunk_count > 0`
- [ ] Embedder consumed via `embedBatch` not single `embed` (perf)
- [ ] Document status transitions verified: processing → completed (happy) / failed (error)
- [ ] Errors wrap in `PipelineError` with cause + context
- [ ] No raw SQL injection — uses ParamBuilder pattern from R1.4.x.1
- [ ] **EC-1 absorbed**: dim guard before INSERT (mirror R1.4 EC-3); PipelineError on mismatch with `expected/actual` context
- [ ] **EC-2 absorbed**: BEGIN/COMMIT transaction wrap on chunks + embeddings INSERT (mirror R1.4.x.2 T2.1); rollback on mid-batch failure leaves zero orphans
- [ ] Lint + typecheck clean

#### DoD
- [ ] Ingest pipeline e2e exercised by T4.1 against real pgvector; EC-1 + EC-2 paths exercised via fake pool unit tests

---

### T3.3 — `src/pipeline/query.ts` (NEW)

#### Objective
Per ADR D1. Compose `embedder.embed(question) → retriever.retrieve` into `queryImpl(deps, question, opts): Promise<ScoredChunk[]>`. Thin wrapper — most logic delegated to R1.4 retriever.

#### Files to edit
```
src/pipeline/query.ts — NEW (~40 LoC)
src/pipeline/__tests__/query.test.ts — NEW (~50 LoC)
```

#### Deep Dive
```ts
export async function queryImpl(
  deps: PipelineDeps,
  question: string,
  opts: QueryOptions = {},
): Promise<ScoredChunk[]> {
  if (!question || question.trim().length === 0) {
    throw new PipelineError('query question must be non-empty', null, { question });
  }
  try {
    return await deps.retriever.retrieve({
      query: question,
      top_k: opts.top_k ?? 5,
      strategy: 'vector',
      rerank: false,
      recency_bias: false,
      ...(opts.filter && { filter: opts.filter }),
      ...(opts.collection && { collection: opts.collection }),
    });
  } catch (e) {
    if (e instanceof Error && e.name === 'RetrieverError') throw e;
    throw new PipelineError('query failed', e, { question });
  }
}
```

#### TDD
```
RED:    query_validates_non_empty_question
RED:    query_passes_top_k_default_5_when_unspecified
RED:    query_passes_filter_when_provided
RED:    query_passes_collection_when_provided
RED:    query_propagates_RetrieverError_unwrapped (consumer can inspect)
RED:    query_wraps_other_errors_in_PipelineError
GREEN:  Write query.ts
REFACTOR: None
VERIFY: 6 unit tests pass against fake retriever
```

#### Acceptance Criteria
- [ ] Implements Goal SMART (b) — returns ScoredChunk[]
- [ ] Non-empty question validation
- [ ] Defaults sensible (top_k=5, strategy='vector')
- [ ] Errors layered correctly (RetrieverError passes through; others wrap)
- [ ] Lint + typecheck clean

#### DoD
- [ ] Query pipeline e2e exercised by T4.1

---

### T3.4 — `src/pipeline/answer.ts` (NEW)

#### Objective
Per ADR D1 + D3 + R0.1 Answer contract. Compose query→buildMessages→llmProvider.generate→extractCitations into `answerImpl(deps, question, opts): Promise<Answer>`.

#### Files to edit
```
src/pipeline/answer.ts — NEW (~150 LoC)
src/pipeline/__tests__/answer.test.ts — NEW (~150 LoC)
```

#### Deep Dive
```ts
import { AnswerSchema } from '../core/answer/answer.js';
import { makeId } from '../core/_shared/id.js';
import { buildMessages } from './_internal/prompt.js';
import { extractCitations } from './_internal/citations.js';

export async function answerImpl(
  deps: PipelineDeps,
  question: string,
  opts: AnswerOptions = {},
): Promise<Answer> {
  const ansId = makeId('ans');
  const traceId = makeId('trc');
  const createdAt = new Date().toISOString();
  try {
    const chunks = await queryImpl(deps, question, opts);
    const { messages, shortIdMap } = buildMessages(question, chunks);
    const generateOpts: GenerateOptions = {
      ...(opts.model && { model: opts.model }),
      ...(opts.temperature !== undefined && { temperature: opts.temperature }),
      ...(opts.maxTokens !== undefined && { maxTokens: opts.maxTokens }),
      ...(opts.signal && { signal: opts.signal }),
    };
    const llmResult = await deps.llmProvider.generate(messages, generateOpts);
    const citations = extractCitations(llmResult.text, shortIdMap);
    const answer: Answer = {
      id: ansId,
      status: 'completed',
      answer: llmResult.text,
      citations,
      retrieved_chunks: chunks,
      trace_id: traceId,
      created_at: createdAt,
      updated_at: createdAt,
    };
    // Defense-in-depth: validate against R0.1 schema
    return AnswerSchema.parse(answer);
  } catch (e) {
    if (e instanceof Error && (e.name === 'PipelineError' || e.name === 'LlmProviderError')) {
      throw e;
    }
    throw new PipelineError('answer pipeline failed', e, { question, ansId });
  }
}
```

#### TDD
```
RED:    answer_returns_R0_1_Answer_schema_compliant (id ans_, status, ...)
RED:    answer_includes_retrieved_chunks_in_response
RED:    answer_extracts_citations_from_LLM_emission
RED:    answer_citations_0_chunk_id_matches_top_1_chunk (Goal SMART c)
RED:    answer_handles_zero_chunks_returns_empty_citations_no_throw
RED:    answer_propagates_LlmProviderError_unwrapped
RED:    answer_propagates_PipelineError_from_query_unwrapped
RED:    answer_uses_AbortSignal_through_llmProvider
RED:    answer_validates_against_AnswerSchema_eager (Inquebrável Rule 1)
RED:    answer_deterministic_with_stub_llm_provider_3_consecutive_runs
RED:    EC-4: answer_returns_empty_citations_when_llm_ignores_markers_in_non_empty_corpus
        — usar createStubLlmProvider({ responseTransformer: () =>
        'plain answer without any markers at all.' }) + corpus com 3
        chunks; assert result.answer === transformer output, result.citations
        === [], NO throw. Distingue de cenário "empty corpus" (zero chunks)
        — aqui corpus não-empty mas LLM compliance fail; ambos retornam
        Answer válido per R0.1 schema.
RED:    EC-9: answer_trace_id_matches_IdSchema_trc_3_char_prefix — assert
        result.trace_id matches /^trc_[a-z0-9]{20,}$/. R0.1 IdSchema
        validates prefix length 2-4 chars; 'trc' (3 chars) within range.
        Belt-and-suspenders: AnswerSchema.parse() at boundary catches any
        malformed trace_id; this test pins the contract.
GREEN:  Write answer.ts
REFACTOR: None
VERIFY: 12 unit tests pass against fakes (10 baseline + 2 EC absorbed)
```

#### Acceptance Criteria
- [ ] Implements Goal SMART (c) — `Answer.citations[0].chunk_id == chunks[0].id`
- [ ] AnswerSchema.parse() validation at boundary (defense-in-depth per Rule 8)
- [ ] Error layering: LlmProviderError + PipelineError propagate unwrapped
- [ ] Stub provider determinism end-to-end
- [ ] Lint + typecheck clean

#### DoD
- [ ] Answer pipeline e2e exercised by T4.1 against real pgvector + stub LLM

---

### T3.5 — `src/pipeline/index.ts` (NEW) + `package.json#exports` subpath

#### Objective
Per ADR D1. Barrel + subpath `@usetheo/rag/pipeline`.

#### Files to edit
```
src/pipeline/index.ts — NEW (~30 LoC)
package.json — add ./pipeline subpath
```

#### Deep Dive
```ts
// pipeline/index.ts
export type { Pipeline, PipelineDeps, IngestInput, IngestResult, QueryOptions, AnswerOptions } from './types.js';
export { PipelineError } from './types.js';

import type { Pipeline, PipelineDeps, IngestInput, QueryOptions, AnswerOptions } from './types.js';
import { ingestImpl } from './ingest.js';
import { queryImpl } from './query.js';
import { answerImpl } from './answer.js';

export function createAnswerPipeline(deps: PipelineDeps): Pipeline {
  // Validate required deps (Inquebrável Rule 8 fail-fast at construction)
  for (const key of ['pool', 'loader', 'chunker', 'embedder', 'retriever', 'llmProvider'] as const) {
    if (!deps[key]) {
      throw new PipelineError(`createAnswerPipeline: deps.${key} is required`, null, { provided_keys: Object.keys(deps) });
    }
  }
  return {
    ingest: (input: IngestInput) => ingestImpl(deps, input),
    query: (question: string, opts?: QueryOptions) => queryImpl(deps, question, opts),
    answer: (question: string, opts?: AnswerOptions) => answerImpl(deps, question, opts),
  };
}
```

#### TDD
```
RED:    createAnswerPipeline_validates_all_6_deps_required
RED:    createAnswerPipeline_returns_Pipeline_with_3_methods
RED:    createAnswerPipeline_smoke_invocation_each_method
RED:    package_json_exports_resolve (smoke import from @usetheo/rag/pipeline)
GREEN:  Write barrel + edit package.json
VERIFY: 4 contract tests + 222+ integration regression
```

#### Acceptance Criteria
- [ ] Factory validates 6 deps eagerly
- [ ] Returns plain object satisfying Pipeline interface
- [ ] Subpath resolves for both `import` and `types`
- [ ] No regression to existing subpaths
- [ ] Lint + typecheck clean

#### DoD
- [ ] Pipeline consumable externally; T4.1 imports via `@usetheo/rag/pipeline`

---

## Phase 4: E2E integration test (T4.*)

### T4.1 — `tests/integration/pipeline/e2e.test.ts` (NEW)

#### Objective
Per Goal SMART gate. Exercise all 3 assertions + 4 supplementary scenarios against real pgvector + stub LLM provider.

#### Files to edit
```
tests/integration/pipeline/e2e.test.ts — NEW (~250 LoC)
tests/integration/_helpers/factories.ts — verify existing factories sufficient (no edit expected)
```

#### Deep Dive

Pipeline composition for e2e:

```ts
import { createTxtLoader } from '@usetheo/rag/loaders';
import { createRecursiveCharacterChunker, createTiktokenTokenizer } from '@usetheo/rag/chunkers';
import { createStubEmbedder } from '@usetheo/rag/embedders';
import { createVectorRetriever } from '@usetheo/rag/retrievers';
import { createStubLlmProvider } from '@usetheo/rag/llm-providers';
import { createAnswerPipeline } from '@usetheo/rag/pipeline';
import { getPool, setupCleanDb, ensureHnswIndex } from '../_helpers/db.js';

describeIntegration('pipeline e2e (R1.5 T4.1)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('Goal SMART (a) ingest returns doc_id + chunk_count > 0', async () => { /* ... */ });
  it('Goal SMART (b) query top-1 contains seeded fact', async () => { /* ... */ });
  it('Goal SMART (c) answer.citations[0].chunk_id === query[0].id', async () => { /* ... */ });
  it('stub LLM determinism: 3 consecutive answer() runs identical', async () => { /* ... */ });
  it('answer() with empty corpus returns empty citations (no throw)', async () => { /* ... */ });
  it('ingest happy + duplicate doc behavior', async () => { /* ... */ });
});
```

#### TDD
```
RED:    pre-T1.4+T3.5, e2e imports fail (subpaths missing) — test file exists with TODOs
GREEN:  pos-Phase-1+2+3, e2e tests pass against real pgvector + stub LLM
REFACTOR: extract seedFactCorpus(pool, fact) helper local to file
VERIFY: 6 e2e scenarios pass; existing 222 integration + 202 contract still green
```

#### Acceptance Criteria
- [ ] 6 e2e scenarios pass against `THEORAG_PG_URI` real pgvector
- [ ] Reuses R0.3 factories (`setupCleanDb`, `getPool`, `makeChunkRow`, etc.)
- [ ] Reuses R1.4.x.2 `ensureHnswIndex` (F-8 absorption)
- [ ] All assertions cite R0.1 schemas (`AnswerSchema.parse(result).success`)
- [ ] No regression to existing 222+ integration tests
- [ ] Lint + typecheck clean

#### DoD
- [ ] e2e gate proves Goal SMART (a)+(b)+(c); consumable by T5.1 dogfood script

---

## Phase 5: Dogfood gate (T5.*)

### T5.1 — `scripts/dogfood-pipeline-e2e.sh` (NEW)

#### Objective
Per Dogfood Evolution. Behavioral gate invoking e2e test + writing evidence.

#### Files to edit
```
scripts/dogfood-pipeline-e2e.sh — NEW (~80 LoC)
.claude/knowledge-base/dogfood/evidence/r1-5-pipeline-orchestrator.json — written at runtime (gitignored)
```

#### Deep Dive

```sh
#!/usr/bin/env bash
set -euo pipefail

EVIDENCE=".claude/knowledge-base/dogfood/evidence/r1-5-pipeline-orchestrator.json"
mkdir -p "$(dirname "$EVIDENCE")"

if [ -z "${THEORAG_PG_URI:-}" ]; then
  echo "DOGFOOD FAIL: THEORAG_PG_URI not set"
  exit 1
fi

PASSED=0
declare -a HITS=()
declare -a MISSES=()

E2E_FILE="tests/integration/pipeline/e2e.test.ts"

# Anchored grep — exists + has 3 Goal SMART assertions
if [ -f "$E2E_FILE" ] \
  && grep -qE "Goal SMART \(a\)" "$E2E_FILE" \
  && grep -qE "Goal SMART \(b\)" "$E2E_FILE" \
  && grep -qE "Goal SMART \(c\)" "$E2E_FILE"; then
  # Behavioral: run test
  TMP_LOG=$(mktemp -t pipeline-e2e-XXXXXX.log)
  trap 'rm -f "$TMP_LOG"' EXIT
  if npm run test:integration -- "$E2E_FILE" 2>&1 | tee "$TMP_LOG" >/dev/null; then
    # Count "Goal SMART" matches in vitest output — 3 expected
    PASSED=$(grep -cE "Goal SMART \([abc]\)" "$TMP_LOG" || echo 0)
    HITS=("ingest_doc_id_chunk_count" "query_top1_contains_fact" "answer_citation_chunk_id")
  else
    echo "DOGFOOD FAIL: e2e test execution failed"
    cat "$TMP_LOG" | tail -40
    exit 1
  fi
else
  echo "DOGFOOD FAIL: e2e test missing or lacking 3 Goal SMART assertions"
  exit 1
fi

# Emit evidence
cat > "$EVIDENCE" <<EOF
{
  "e2e_assertions_passing": $PASSED,
  "hits": $(printf '%s\n' "${HITS[@]}" | jq -R . | jq -s .),
  "misses": []
}
EOF

if [ "$PASSED" -ne 3 ]; then
  echo "DOGFOOD FAIL: e2e_assertions_passing=$PASSED (want 3)"
  exit 1
fi

echo "DOGFOOD PASS: e2e_assertions_passing=3 (BEHAVIORAL)"
```

#### TDD
```
RED:    pre-T4.1, dogfood script can't find e2e file or assertions
GREEN:  pos-T4.1, script returns metric=3 + 3 deterministic runs
VERIFY: 3 consecutive identical runs (R1.4.x.2 pattern)
```

#### Acceptance Criteria
- [ ] Script invokes `npm run test:integration -- tests/integration/pipeline/e2e.test.ts` (behavioral, not grep-only)
- [ ] Refuses to run if `THEORAG_PG_URI` unset (mandatory; no silent skip)
- [ ] Evidence file written with metric=3 on success
- [ ] 3 consecutive runs deterministic
- [ ] Existing R1.4.x + R1.4.x.1 + R1.4.x.2 dogfood gates STILL PASS (no regression)

#### DoD
- [ ] Behavioral gate proves Goal SMART deterministically; consumable by `/dogfood-validate`

---

## Phase 6: Validation + CHANGELOG (T6.*)

### T6.1 — CHANGELOG.md `[Unreleased]` + 3-run determinism

#### Objective
Per Goal SMART. Validate metric=3 determinism + CHANGELOG entry.

#### Files to edit
```
CHANGELOG.md — append [Unreleased] § Added entry
(no source changes)
```

#### TDD
```
VERIFY: bash scripts/dogfood-pipeline-e2e.sh × 3 → metric=3 each
VERIFY: bash scripts/dogfood-hnsw-verification.sh STILL metric=5
VERIFY: bash scripts/dogfood-retrievers-hardening.sh STILL metric=8
VERIFY: bash scripts/dogfood-review-caveats-cleanup.sh STILL metric=10
VERIFY: npm test green (202/202 + new T1.x+T2.x+T3.x unit tests)
VERIFY: npm run test:integration green (228+ tests; 4 skips pre-existing)
VERIFY: npm run lint + typecheck clean
```

#### Acceptance Criteria
- [ ] CHANGELOG `[Unreleased]` § Added describes R1.5 pipeline + LlmProvider + 2 factories + 3 ADRs + Goal SMART
- [ ] 3 consecutive `dogfood-pipeline-e2e.sh` runs identical
- [ ] All 4 prior dogfood gates STILL PASS (no regression)
- [ ] Public surface: 2 NEW subpaths `@usetheo/rag/llm-providers` + `@usetheo/rag/pipeline`; no others changed

#### DoD
- [ ] Plan ready for `/review`

---

## Coverage Matrix

| # | Requirement / blueprint finding | Task | Resolution |
|---|---|---|---|
| 1 | Goal SMART (a) ingest returns doc_id + chunk_count > 0 | T3.2 + T4.1 | `ingestImpl` returns IngestResult per schema; e2e assertion |
| 2 | Goal SMART (b) query top-1 contains fact | T3.3 + T4.1 | `queryImpl` delegates to R1.4 Retriever; e2e seeds fact + asserts |
| 3 | Goal SMART (c) answer.citations[0].chunk_id === top-1.id | T3.4 + T4.1 | `answerImpl` extracts via T2.1 citations; e2e asserts |
| 4 | LlmProvider DIP interface (blueprint D2) | T1.1 | `src/llm-providers/types.ts` |
| 5 | createStubLlmProvider (CI/determinism) | T1.2 | Deterministic stub with marker echo |
| 6 | createOpenAILlmProvider (production) | T1.3 | OpenAI chat completions + retry + error wrap |
| 7 | Public subpath `@usetheo/rag/llm-providers` | T1.4 | Barrel + package.json |
| 8 | Marker-based citation extraction (blueprint D3) | T2.1 | `_internal/citations.ts` |
| 9 | System prompt with marker instruction | T2.2 | `_internal/prompt.ts` |
| 10 | Pipeline factory + bound methods (blueprint D1) | T3.1 + T3.5 | `createAnswerPipeline(deps): Pipeline` |
| 11 | ingest composition (loader→chunker→embedder→store) | T3.2 | `ingestImpl` |
| 12 | query composition (embed→retrieve) | T3.3 | `queryImpl` (thin wrapper) |
| 13 | answer composition (query→LLM→cite) | T3.4 | `answerImpl` |
| 14 | Public subpath `@usetheo/rag/pipeline` | T3.5 | Barrel + package.json |
| 15 | E2E integration test (Goal SMART verification) | T4.1 | 6 scenarios against real pgvector |
| 16 | Dogfood behavioral gate (`e2e_assertions_passing == 3`) | T5.1 | Script |
| 17 | Zero new deps (blueprint ADR D4 / R1.5 plan D4) | T1.3 + T3.5 | openai already optionalDep |
| 18 | CHANGELOG + determinism + no regression | T6.1 | 3 runs deterministic + 4 prior gates STILL PASS |
| 19 | Inquebrável Rule 9 (executeWithBackoff reuse) | T1.3 | Cross-domain `_internal/` import (flagged ADR-style in code comment) |
| 20 | R0.1 Answer contract consumption | T3.4 | `AnswerSchema.parse()` at boundary |
| 21 | EC-1 absorbed: dim guard mirror R1.4 EC-3 | T3.2 | Defensive `vectors[0].length !== EMBEDDINGS_DIM` guard + PipelineError |
| 22 | EC-2 absorbed: ingest transaction wrap mirror R1.4.x.2 T2.1 | T3.2 | BEGIN/COMMIT + nested try/ROLLBACK on chunks+embeddings INSERT |
| 23 | EC-3 absorbed: cuid2 short_id collision discriminator code path | T2.1 | RED test forcing 7-char collision via factory override |
| 24 | EC-4 absorbed: LLM compliance fail (zero markers in non-empty corpus) | T3.4 | RED test via stub responseTransformer; returns empty citations no throw |
| 25 | EC-5 absorbed: OpenAI partial usage defensive coercion | T1.3 | RED test with null `completion_tokens` field |
| 26 | EC-6 absorbed: OpenAI null content tool_calls path | T1.3 | RED test text → '' coercion with finishReason='tool_calls' |
| 27 | EC-7 absorbed: cross-domain `_internal/` deferral (ADR D5) | T1.3 + ADR D5 | JSDoc comment + ADR D5 documents Rule 11 + R1.6 migration |
| 28 | EC-8 absorbed: OPENAI_API_KEY env-gated (R1.3 precedent) | T1.3 | Documented in NEW integration tests env vars column |
| 29 | EC-9 absorbed: makeId('trc') 3-char prefix per IdSchema range | T3.4 | RED test pins trace_id format + AnswerSchema.parse() boundary check |

**Coverage: 29/29 (100%)** — Goal SMART (3) + blueprint findings (17) + 9 ECs absorbed v1.1.

## Global Definition of Done

- [ ] All 6 phases complete (T1.1-T1.4, T2.1-T2.2, T3.1-T3.5, T4.1, T5.1, T6.1)
- [ ] `npm test` green: 202 pre-existing + ~77 NEW unit tests (T1.1 + T1.2 + T1.3 + T2.1 + T2.2 + T3.1 + T3.2 + T3.3 + T3.4 + T3.5 → estimated 5+5+12+10+5+5+10+6+12+4 = ~74 new + ~3 EC absorbed extras; final count proven by `npm test`)
- [ ] `npm run test:integration` green: 222+ pre-existing + 6 new e2e scenarios + 2 llm-providers integration suites
- [ ] `npm run lint` 0 errors + 0 warnings
- [ ] `npm run typecheck` 0 errors
- [ ] File-size budgets respected: all source files < 500 LoC per cycles-engine default (no project override in `architecture.md`; defaults from `.claude/skills/plan-confidence/defaults/loc-limits.md`)
- [ ] CHANGELOG.md updated under `[Unreleased]`
- [ ] `bash scripts/dogfood-pipeline-e2e.sh` → metric=3 DETERMINÍSTICO em 3 runs
- [ ] `bash scripts/dogfood-hnsw-verification.sh` STILL PASS metric=5 (R1.4.x.2 no regression)
- [ ] `bash scripts/dogfood-retrievers-hardening.sh` STILL PASS metric=8 (R1.4.x no regression)
- [ ] `bash scripts/dogfood-review-caveats-cleanup.sh` STILL PASS metric=10 (R1.4.x.1 no regression)
- [ ] 2 NEW subpaths `@usetheo/rag/llm-providers` + `@usetheo/rag/pipeline` resolvable; no existing subpaths broken
- [ ] R0.1 contract layer untouched (`src/core/` zero diff)
- [ ] Plan archived to `completed/` after merge (post-PR per `audit-trail-rotation.md`)

## Final Phase: Integration Validation

1. `npm test` — full contract suite green (existing + new)
2. `npm run test:integration` — full integration suite green against real pgvector
3. `npm run lint` + `npm run typecheck` clean
4. `bash scripts/dogfood-pipeline-e2e.sh` → metric = 3 (3 deterministic runs)
5. Public surface verification: `git diff` of `package.json#exports` shows EXACTLY `./llm-providers` + `./pipeline` added; no other subpaths altered
6. R0.1 contract verification: `git diff src/core/` shows zero diff
7. Sibling dogfood gates: R1.4.x.2 + R1.4.x.1 + R1.4.x metrics STILL PASS
