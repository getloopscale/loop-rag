# Plan: R1.5.x — Absorb /review R1.5 caveats (1 CRITICAL + 4 MAJOR)

> **Version 1.1** — Cleanup slice that absorbs the 5 load-bearing caveats raised by `/review r1-5-pipeline-orchestrator` (`.claude/knowledge-base/reviews/r1-5-pipeline-orchestrator-review-2026-06-04.md`). F-arch-1 is CRITICAL — `src/pipeline/ingest.ts` hardcodes `provider='stub'` + `model='pipeline'` in the `embeddings` INSERT regardless of the injected Embedder, violating R0.2 schema honesty + R1.3 `ChunkedEmbeddingMeta` contract. Fixing this requires a small `Embedder` interface bump (T1.1) which ripples to the 2 R1.3 factories (stub + openai) and to R1.5 `ingest.ts`. The 4 MAJORs are surgical fixes (≤15 LoC each) bundled in the same slice. Keeps R1.5 state clean before R2.1 hybrid retrieval starts.
>
> **Changelog v1.0 → v1.1 (2026-06-04):** Absorveu 6 ECs de `.claude/knowledge-base/reviews/r1-5-x-pipeline-review-caveats-edge-cases-2026-06-04.md`:
> - EC-1 (MUST FIX): T1.1 atomicidade — interface bump + 2 factories + e2e adapter MUST land em SINGLE commit; NEW ADR D6 documenta o pattern; T1.1 expanded to include T1.2+T1.3+e2e adapter Files to edit.
> - EC-2 (MUST FIX): T2.4 NEW step — `bash .claude/scripts/attest-plan.sh r1-5-pipeline-orchestrator` IMEDIATAMENTE após o plan v1.1 → v1.2 edit, mesmo commit. Prevents tamper warnings em sessões futuras referenciando R1.5 plan.
> - EC-3 (SHOULD TEST → DOCUMENT): Investigado — `check_integration_tests.py` NÃO enforça `plan_contract_extension_undeclared`. Field-level extension nota adicionada à sub-table como cross-cycle visibility (não hard-cap risk).
> - EC-4 (SHOULD TEST): T1.4 + createAnswerPipeline eager validation — adicionar runtime guard contra `embedder.provider`/`embedder.model` ausentes (consumer via `as any`). NEW RED test em T1.4.
> - EC-5 (SHOULD TEST): T3.2 CHANGELOG — substituir seção "Documentation" por "Changed" per Keep a Changelog spec + Inquebrável Rule 6 canonical sections.
> - EC-6 (DOCUMENT): T1.1 — `Embedder.provider` literal union `'stub' | 'openai'` será extended para `+ 'local'` quando R1.3.x `createLocalEmbedder` land. Documentado em JSDoc.
> - EC-7 (DOCUMENT): R1.5 plan amendment em active dir (NÃO completed/) é honest per audit-trail-rotation.md — plan lifecycle ainda não fechou.

## Goal

> "Enable consumers of `createAnswerPipeline` to wire any concrete `Embedder` (stub OR openai) so that the persisted `embeddings.provider` + `embeddings.model` columns reflect the actual injected provider identity, measured by `r1_5_review_caveats_absorbed == 5` (1 CRITICAL F-arch-1 + 4 MAJOR F-arch-2 / F-arch-11 / F-dom-1 / F-tests-1+2 each fixed by a named commit OR explicit ADR-dismissed in this plan)."

## Dogfood Evolution

- **metric_name**: `r1_5_review_caveats_absorbed`
- **target_value**: `== 5` (1 per CRITICAL/MAJOR caveat from /review r1-5-pipeline-orchestrator)
- **validation_command**: `bash scripts/dogfood-r1-5-review-caveats.sh`
- **evidence_path**: `.claude/knowledge-base/dogfood/evidence/r1-5-x-pipeline-review-caveats.json`
- **severity**: blocking

## Context

`/review r1-5-pipeline-orchestrator` returned NEEDS_FIXES on 2026-06-04 (commit `dfc8b7b`) with 7 reviewers spawned (4 baseline + 3 domain). Aggregate after dedup: 0 BLOCKER / **1 CRITICAL** / **4 MAJOR** / 10 MINOR / 22 INFO. Per `cycle-review.md § Hard gates rule 3`, merge to `main` is blocked until the CRITICAL is resolved.

The 5 load-bearing caveats:

- **F-arch-1 CRITICAL** — `src/pipeline/ingest.ts:65-76` hardcodes `provider='stub'` + `model='pipeline'` in the `embeddings` INSERT regardless of `deps.embedder` identity. Violates R0.2 unique index `(chunk_id, provider, model)` semantics + R1.3 documented `ChunkedEmbeddingMeta` contract (`src/embedders/types.ts:48-60`). A consumer wiring `createOpenAIEmbedder` will silently persist rows labeled `provider='stub'` — provider/model column becomes a lie. R2.1 hybrid retrieval that filters by `provider/model` would be broken from day 1.
- **F-arch-2 MAJOR** — `DEFAULT_COLLECTION_ID = 'col_default'` magic literal (`src/pipeline/ingest.ts:80`) does NOT conform to R0.1 `IdSchema('col')` shape (`col_` + 24-char cuid2). Production ingest without explicit `collection_id` will FK-fail with raw pgvector error.
- **F-arch-11 MAJOR** — `as never` double-casts in `src/pipeline/ingest.ts:107-114` (`deps.loader.load(input.source as never)` + `deps.chunker.chunk(loaded as AsyncIterable<never>)`) defeat DIP type safety. `never` accepts nothing structurally; the casts silence the typechecker without enforcing runtime validation.
- **F-dom-1 MAJOR** — `src/pipeline/ingest.ts:173-180` catch wraps `LoaderError` / `ChunkerError` / `EmbedderError` into `PipelineError`, breaking parity with `query.ts` (unwraps `RetrieverError`) and `answer.ts` (unwraps `LlmProviderError`). Callers lose discrimination ability; inconsistent with Inquebrável Rule 8.
- **F-tests-1+2 / F-xval-1 MAJOR** — Plan v1.1 declared 2 NEW integration test files at `tests/integration/llm-providers/{stub,openai}-llm-provider.test.ts` (lines 89-90 of the plan + EC-8 absorbed) — neither file was created. The directory exists but is empty. Equivalent unit tests landed at `src/llm-providers/__tests__/` (6 + 12 tests). `src/llm-providers/openai-llm-provider.ts:24-25` JSDoc references the absent path.

R1.4.x.1 (`review-caveats-cleanup`) shipped on 2026-06-03 as the canonical precedent: cleanup slice absorbing /review caveats inline before the next major slice starts. Same shape applies here.

Mitigations observed for F-tests-1+2:
- Pipeline e2e at `tests/integration/pipeline/e2e.test.ts:160-173` exercises stub LLM determinism end-to-end ("stub LLM determinism: 3 consecutive answer() runs identical") — covers the stub contract scenario.
- The openai SDK auth path is already validated by R1.3 live smoke at `tests/integration/embedders/openai-embedder.test.ts` (same `OPENAI_API_KEY` env gating).

Project rules consumed:
- `architecture.md` (DIP, `_internal/` convention, file-size budget 500 LoC).
- `contracts-and-integration-tests-golden-rule.md` (mandatory `## Integration Tests` section).
- `plan-confidence-golden-rule.md` (Coverage Matrix 100%, ADR alternatives, TDD discipline).
- `code-quality-golden-rule.md` (no dead code introduced; no fabricated symbols).
- `cycle-review.md` (CRITICAL hard gate — must fix OR ADR-DEFER with sunset).

Inquebráveis honored: Rule 1 (95% confidence — fix paths concrete per review report), Rule 3 (extreme honesty at the data layer — F-arch-1 is the canonical schema-honesty case), Rule 8 (typed domain errors), Rule 9 (Não reinvente — no new deps), Rule 11 (YAGNI — fix only the 5 caveats; 10 MINORs deferred to follow-up cleanup), Rule 13.5 (DIP — Embedder interface extension is the canonical DIP move vs hardcoded literals).

## Objective

- [ ] **F-arch-1** (CRITICAL — schema honesty): Extend `Embedder` interface with required `provider: 'stub' | 'openai'` + `model: string` readonly fields; update `createStubEmbedder` + `createOpenAIEmbedder` to expose them; update `src/pipeline/ingest.ts` to read `deps.embedder.provider` + `deps.embedder.model` into the INSERT.
- [ ] **F-arch-2** (MAJOR — FK safety): Make `IngestInput.collection_id` REQUIRED (drop the `DEFAULT_COLLECTION_ID` sentinel); fail-fast at TS compile time + runtime guard.
- [ ] **F-arch-11** (MAJOR — DIP type safety): Drop the `as never` double-casts in `ingest.ts:107-114`; thread `unknown` honestly OR document the contract via JSDoc.
- [ ] **F-dom-1** (MAJOR — error unwrap parity): Extend `ingest.ts` catch to unwrap `LoaderError` / `ChunkerError` / `EmbedderError` to match `query.ts` / `answer.ts` behavior.
- [ ] **F-tests-1+2 / F-xval-1** (MAJOR — plan/code drift): Decision via ADR D5: ADR-DEFER the 2 declared integration test files with explicit rationale (stub covered by pipeline e2e; openai covered by R1.3 live smoke); REMOVE the dangling JSDoc reference at `openai-llm-provider.ts:24-25`; AMEND R1.5 plan v1.1 → v1.2 with ADR-DEFER note in `## Integration Tests` sub-tables.

## Integration Tests

### Existing contracts consumed

| Subpath | Used for | Reference |
|---|---|---|
| `@usetheo/rag/embedders` | Bump `Embedder` interface — add `provider` + `model` readonly fields. Breaking change to the type (NOT runtime); 2 in-tree factories (stub + openai) update in same atomic commit. | R1.3 ADR D1 |
| `@usetheo/rag/pipeline` | `IngestInput.collection_id` becomes REQUIRED (breaking). `src/pipeline/ingest.ts` consumes `deps.embedder.provider` / `.model`. | R1.5 ADR D1 |
| `@usetheo/rag/contract/document` | Unchanged (R0.1 baseline) | R0.1 ADR D2 |

### Existing integration tests this plan TOUCHES

| Test file | What changes | Why |
|---|---|---|
| `tests/integration/embedders/stub-embedder.test.ts` | Add 1 assertion verifying `embedder.provider === 'stub'` + `embedder.model === 'stub'` exposed (T1.2 contract); existing scenarios unchanged. | F-arch-1 fix surface |
| `tests/integration/embedders/openai-embedder.test.ts` | Add 1 assertion verifying `embedder.provider === 'openai'` + `embedder.model === <resolved>` exposed (T1.3 contract); existing scenarios unchanged. | F-arch-1 fix surface |
| `tests/integration/pipeline/e2e.test.ts` | (a) Pass `collection_id` explicitly to every `ingest()` call (already does per current state — re-verify); (b) Add 1 scenario asserting `embeddings.provider` + `embeddings.model` columns in DB reflect injected embedder identity. | F-arch-1 + F-arch-2 fix surfaces |

### NEW integration tests this plan ADDS

| Test file | Scenarios covered | Fixtures used | Env vars required |
|---|---|---|---|
| (none — F-tests-1+2 resolved via ADR-DEFER D5; mitigation via existing pipeline e2e + R1.3 live smoke) | | | |

### NEW public contracts EXTENDED

> **Note (EC-3 absorbed):** Both rows below describe **field-level breaking changes within EXISTING subpaths** — no NEW keys added to `package.json#exports`. Documented here for cross-cycle visibility per `cycle-review.md` (so `/review` can audit "did the diff actually cover the surface"). Investigated `check_integration_tests.py` — it does NOT enforce `plan_contract_extension_undeclared` today; only docs mention it. No hard-cap risk.

| Subpath | Schema location | Why |
|---|---|---|
| `@usetheo/rag/embedders` (field-level) | `src/embedders/types.ts` | `Embedder` interface gains 2 readonly fields (`provider`, `model`) — minor breaking for external implementers (none today; 2 in-tree factories updated in same commit per ADR D6). Documented in CHANGELOG `[Unreleased]` `Changed`. |
| `@usetheo/rag/pipeline` (field-level) | `src/pipeline/types.ts` | `IngestInput.collection_id` becomes REQUIRED (no default). Breaking for any consumer relying on the `DEFAULT_COLLECTION_ID` sentinel (0 consumers today). Documented in CHANGELOG `[Unreleased]` `Changed`. |

### Integration scenarios coverage matrix

| # | Scenario | Test file | Assertion |
|---|---|---|---|
| 1 | Stub embedder exposes provider+model identity | `tests/integration/embedders/stub-embedder.test.ts` | `embedder.provider === 'stub' && embedder.model === 'stub'` |
| 2 | OpenAI embedder exposes provider+model identity | `tests/integration/embedders/openai-embedder.test.ts` | `embedder.provider === 'openai' && embedder.model === 'text-embedding-3-small'` |
| 3 | Pipeline INSERT honors injected embedder identity | `tests/integration/pipeline/e2e.test.ts` | DB row `embeddings.provider = stub_embedder.provider AND embeddings.model = stub_embedder.model` |
| 4 | Goal SMART (a) ingest still passes after collection_id REQUIRED | `tests/integration/pipeline/e2e.test.ts` | unchanged: `result.doc_id` matches `/^doc_/` + `result.chunk_count > 0` |
| 5 | Goal SMART (b) query top-1 still contains seeded fact | `tests/integration/pipeline/e2e.test.ts` | unchanged: `chunks[0].text contains 'Poseidonia'` |
| 6 | Goal SMART (c) answer.citations[0].chunk_id === top-1.id | `tests/integration/pipeline/e2e.test.ts` | unchanged |
| 7 | Ingest catch unwraps LoaderError | `src/pipeline/__tests__/ingest.test.ts` | LoaderError thrown by mocked loader propagates with `name === 'LoaderError'` (NOT wrapped in PipelineError) |

## ADRs

### D1 — F-arch-1 resolution path: extend `Embedder` interface with `provider` + `model` fields

- **Decision:** Add `readonly provider: 'stub' | 'openai'` and `readonly model: string` as REQUIRED fields on the `Embedder` interface. Both R1.3 factories (`createStubEmbedder`, `createOpenAIEmbedder`) expose them in the same atomic commit. `src/pipeline/ingest.ts` reads `deps.embedder.provider` + `deps.embedder.model` and threads them into the `embeddings` INSERT.
- **Rationale per `architecture.md` DIP + Inquebrável Rule 13.5:**
  - **Alternative (a) — current path (D1 selected):** Minimal interface surface change; 2 fields; no return-shape mutation; zero new dependencies; per-call cost identical. R1.3 + R1.5 update atomically. Honors R0.2 unique index `(chunk_id, provider, model)` semantics on day 1.
  - **Alternative (b) — promote `Embedder.embedBatch` to return `ChunkedEmbedding[]`:** REJECTED — bigger surface change; every existing Embedder consumer (R1.4 retriever, integration tests, e2e) would need updates. R1.3 explicitly declared `ChunkedEmbedding` for future use but R1.3 / R1.4 consume only `number[][]` today. Defers the schema-honesty fix behind a wider refactor with no immediate benefit. Rule 11 YAGNI.
  - **Alternative (c) — ADR-DEFER F-arch-1 with sunset ≤ 30 days:** REJECTED per `cycle-review.md § Hard gates rule 3` — ships schema-dishonest rows into production for 30 days. Inquebrável Rule 3 (extreme honesty) AND R2.1 hybrid retrieval (next slice) would have to special-case provider='stub' filter logic.
  - **Alternative (d) — Add provider/model to `PipelineDeps` (caller declares):** REJECTED — defeats DIP. The Embedder knows its own identity; making the pipeline declare what it injects is double bookkeeping prone to drift.
- **Consequences:**
  - Breaking change to the `Embedder` interface — but the public type was introduced in R1.3 and has 0 external implementers (only stub + openai in-tree). Effectively non-breaking in practice.
  - CHANGELOG `[Unreleased] > Changed` entry mandatory.
  - Future R1.3.x `createLocalEmbedder` (DEFERRED to R1.3.x per Blueprint EC-7) will need to expose `provider: 'local'` — extend the literal union when that lands.

### D2 — F-arch-2 resolution path: make `IngestInput.collection_id` REQUIRED

- **Decision:** Drop `DEFAULT_COLLECTION_ID = 'col_default'` sentinel. `IngestInput.collection_id` becomes `collection_id: string` (no `?`). TS compile-time enforces the requirement; runtime guard validates the value matches `IdSchema('col')` shape.
- **Rationale per Inquebrável Rule 8 (fail-fast) + Rule 11 (YAGNI):**
  - **Alternative (a) — current path (D2 selected):** Fail-fast at the type system. Consumers know explicitly which collection they're targeting. Zero magic sentinels in production code.
  - **Alternative (b) — keep default; auto-INSERT `(id='col_default', name='default', ...)` row at first ingest:** REJECTED — silent side effect; consumer didn't ask for a collection; the row leaks into observability; non-idempotent (second ingest from a different test would conflict with the first run's leftover).
  - **Alternative (c) — keep default; document that consumers MUST pre-seed `col_default`:** REJECTED — documentation as enforcement is anti-pattern (cycle-implement.md). Fail-fast at the type system is the canonical solution.
- **Consequences:**
  - Breaking change to `IngestInput` — but 0 consumers today (R1.5 just shipped; pipeline e2e test always supplies `collection_id` explicitly per `tests/integration/pipeline/e2e.test.ts:126`). Effectively non-breaking.
  - CHANGELOG `[Unreleased] > Changed` entry.

### D3 — F-arch-11 resolution path: drop `as never` casts; document `TIn=unknown` contract on PipelineDeps

- **Decision:** Drop the `as never` double-casts in `ingest.ts:107-114`. The current signatures `PipelineDeps.loader: Loader<unknown>` + `PipelineDeps.chunker: Chunker<...>` already widen to `unknown`. Pass `input.source` directly (no cast); update JSDoc on `PipelineDeps.loader` documenting that runtime validation lives in the concrete loader (consumer responsibility).
- **Rationale per `architecture.md` DIP type safety:**
  - **Alternative (a) — current path (D3 selected):** Honest typing. `unknown` is more conservative than `never` (never accepts nothing; unknown accepts anything). Concrete loaders already validate their input shape at runtime — R1.1 ADR D1 documents this.
  - **Alternative (b) — thread the generic `TIn` through `PipelineDeps<TIn>`:** REJECTED — wider type surface, breaking change to `createAnswerPipeline<TIn>` factory signature. Rule 11 YAGNI; no consumer today benefits from compile-time TIn narrowing; concrete loaders enforce at runtime.
- **Consequences:**
  - Zero runtime behavior change; types more honest.
  - JSDoc on `PipelineDeps.loader` documents the contract for future readers.

### D4 — F-dom-1 resolution path: unwrap `LoaderError` / `ChunkerError` / `EmbedderError` in ingest catch

- **Decision:** Extend `ingest.ts` catch block to also unwrap the 3 downstream domain errors. Mirror the exact pattern from `query.ts:35-39` and `answer.ts:67-71`.
- **Rationale per Inquebrável Rule 8 (typed errors) + DRY:**
  - **Alternative (a) — current path (D4 selected):** Parity with sibling pipelines. Callers can `try { await pipeline.ingest(...) } catch (e) { if (e.name === 'LoaderError') ... }` and discriminate concretely.
  - **Alternative (b) — wrap everything in `PipelineError`:** REJECTED — current state is this; introduces opacity (`e.cause` chain inspection required).
  - **Alternative (c) — extract a shared `unwrapDomainError` helper:** REJECTED for now — Rule 11 YAGNI; 3 sites in the codebase (query / answer / ingest); promote to `src/_shared/` only when 4th consumer appears.
- **Consequences:**
  - Pure additive — adds 1 line to the catch.
  - Test coverage: new RED test asserts that LoaderError thrown from mocked loader propagates unwrapped.

### D6 — T1.1+T1.2+T1.3+e2e adapter MUST land in a single atomic commit

- **Decision:** The 4 deliverables T1.1 (interface bump), T1.2 (stub factory), T1.3 (openai factory), AND e2e adapter update (`tests/integration/pipeline/e2e.test.ts:60-69`) MUST be committed together in a single atomic commit. Splitting them leaves `develop` with red typecheck (interface field required but factories don't expose it).
- **Rationale per Inquebrável Rule 7 (testes verdes) + `cycle-implement.md` precedent:**
  - **Alternative (a) — current path (D6 selected):** Atomic commit honors green-tests invariant; halt-loop completes per-task even when "task" composes 4 file edits. R1.4.x.1 T2.1 used same pattern (composeFilter breaking change + all callers).
  - **Alternative (b) — split into 4 commits with intermediate `// @ts-expect-error` stubs:** REJECTED — pollutes commit history with red-test states; violates Inquebrável Rule 7.
  - **Alternative (c) — split interface bump into `optional` field first, then promote to required in follow-up commit:** REJECTED — leaves contract ambiguous; consumers wiring during the transition window persist NULL provider/model, recreating F-arch-1.
- **Consequences:**
  - T1.1 Files to edit explicitly enumerates 4 files (interface + 2 factories + e2e adapter).
  - T1.2 + T1.3 documented as sub-deliverables of T1.1 (renamed T1.1a/T1.1b/T1.1c in commit log).
  - DoD: zero intermediate typecheck-red state on `develop`.

### D5 — F-tests-1+2 / F-xval-1 resolution path: ADR-DEFER the 2 declared integration test files

- **Decision:** ADR-DEFER both `tests/integration/llm-providers/{stub,openai}-llm-provider.test.ts` per the following rationale: (1) stub LLM determinism + marker injection contract is exercised end-to-end by `tests/integration/pipeline/e2e.test.ts:160-173` ("stub LLM determinism: 3 consecutive answer() runs identical"); (2) OpenAI SDK auth path + retry semantics are validated by R1.3 live smoke at `tests/integration/embedders/openai-embedder.test.ts` (same openai client + `OPENAI_API_KEY` env-gating); (3) unit tests at `src/llm-providers/__tests__/{stub,openai}-llm-provider.test.ts` (6 + 12 tests) cover the contract surfaces with precision (mocks for OpenAI client). Remove the dangling JSDoc reference at `openai-llm-provider.ts:24-25` and rewrite to point at the unit test path. Amend R1.5 plan v1.1 → v1.2 with the ADR-DEFER acknowledgement in the `## Integration Tests` sub-tables. NO sunset date — this deferral is permanent (the alternative would be to duplicate existing coverage).
- **Rationale per Rule 11 (YAGNI) + DRY:**
  - **Alternative (a) — create the 2 files:** REJECTED — duplicates existing coverage; adds no new behavioral assertions. Rule 11.
  - **Alternative (b) — current path (D5 selected):** Honors existing coverage; removes the lie (dangling JSDoc); amends the plan honestly. R1.4.x.1 precedent applied the same pattern for ADR backfills (F-7 + F-8).
- **Consequences:**
  - R1.5 plan v1.1 → v1.2 amendment is part of this slice (NOT a separate commit upstream — the amendment IS the resolution).
  - JSDoc edit on `openai-llm-provider.ts:24-25` removes 2 lines + adds 2 lines (path correction).
  - CHANGELOG `[Unreleased] > Documentation` entry surfaces the ADR-DEFER honestly.

## Dependencies

### Existing
- All R0.x + R1.1 + R1.2 + R1.3 + R1.4 + R1.4.x + R1.4.x.1 + R1.4.x.2 + R1.5 subpaths + deps consumed as-is.
- No version bumps in this slice.
- `pg ^8.13.0` (already prod — used for the new e2e SELECT assertion against `embeddings` table in T1.5).
- `vitest 4.x` (already devDep — test runner unchanged).

### New
(none — zero new deps; this is a code-fix slice, ADR D4 from R1.5 still applies)

### Removed
(none)

## Dependency Graph

```
Phase 1 (F-arch-1 CRITICAL — interface bump)
   T1.1 Embedder.types.ts adds provider+model ──┐
                                                 ├──▶ T1.4 ingest.ts consumes embedder.provider/.model
   T1.2 stub-embedder exposes 'stub'/'stub' ────┤        └──▶ T1.5 e2e scenario asserts DB row matches
   T1.3 openai-embedder exposes 'openai'/model ─┘

Phase 2 (4 MAJORs — parallel after Phase 1)
   T2.1 (F-arch-2)  IngestInput.collection_id REQUIRED
   T2.2 (F-arch-11) drop `as never` casts
   T2.3 (F-dom-1)   ingest catch unwraps Loader/Chunker/Embedder
   T2.4 (F-tests-1+2 / F-xval-1) ADR-DEFER + JSDoc fix + plan v1.2

Phase 3 (Validation)
   T3.1 dogfood gate script + behavioral run
   T3.2 CHANGELOG entry + R1.5 plan v1.1 → v1.2
```

Phase 1 is sequential (T1.1 blocks T1.2-T1.5 which can parallelize after T1.1 lands). Phase 2 tasks are independent and parallelize. Phase 3 sequential (T3.1 then T3.2).

---

## Phase 1: F-arch-1 CRITICAL — Embedder interface bump + pipeline consumption

**Objective:** Resolve the CRITICAL schema-honesty defect by extending the `Embedder` interface with `provider` + `model` readonly fields and threading them through `src/pipeline/ingest.ts` into the `embeddings` INSERT.

### T1.1 — Extend `Embedder` interface with `provider` + `model` readonly fields

#### Objective
Bump `src/embedders/types.ts` to expose embedder identity at the interface level so the pipeline can persist real provider/model labels (vs hardcoded literals).

#### Evidence
`/review` F-arch-1 evidence: `src/pipeline/ingest.ts:65-76` hardcodes `'stub'` + `'pipeline'` because the current `Embedder` interface exposes only `embed` / `embedBatch` / `dispose` — there is no way for the pipeline to ask the embedder its identity. The R1.3 `ChunkedEmbeddingMeta` shape (`src/embedders/types.ts:48-60`) declares `provider: 'stub' | 'openai'` + `model: string` + `dimensions: number` but is unused. ADR D1 selects path (a) — promote those 2 fields to the Embedder interface itself.

#### Files to edit (EC-1 absorbed — atomic per ADR D6)
```
src/embedders/types.ts — add `readonly provider: 'stub' | 'openai'` and `readonly model: string` to Embedder interface
src/embedders/__tests__/types.test.ts — (NEW or existing) RED contract test asserting interface shape
src/embedders/stub-embedder.ts — return object now includes provider: 'stub' + model: 'stub' (T1.2 deliverable in same commit per D6)
src/embedders/__tests__/stub-embedder.test.ts — RED + assertion for new fields
src/embedders/openai-embedder.ts — return object now includes provider: 'openai' + model: <resolved> (T1.3 deliverable in same commit per D6)
src/embedders/__tests__/openai-embedder.test.ts — RED + assertions
tests/integration/embedders/stub-embedder.test.ts — TOUCH: add 1 assertion `embedder.provider === 'stub' && embedder.model === 'stub'`
tests/integration/embedders/openai-embedder.test.ts — TOUCH: add 1 assertion `embedder.provider === 'openai' && embedder.model === <resolved>`
tests/integration/pipeline/e2e.test.ts — TOUCH: update `createTestEmbedder()` adapter (lines 60-69) to expose `provider: 'stub' as const, model: 'stub-test'` (mandatory per D6 — otherwise typecheck red after T1.1 lands)
```

#### Deep file dependency analysis
- `src/embedders/types.ts` exports `Embedder` interface consumed by: `src/embedders/{stub,openai}-embedder.ts` (T1.2 + T1.3), `src/embedders/index.ts` (re-export), `src/pipeline/types.ts` (`PipelineDeps.embedder`), `src/pipeline/ingest.ts` (`deps.embedder.embedBatch`), `src/retrievers/vector-retriever.ts` (consumes for query-side embed; no INSERT, no provider/model write). Adding 2 readonly fields is a contract extension — no field renames, no method signature changes — downstream consumers compile as before until they OPT IN to reading `provider`/`model`.

#### Deep Dives
- **Type narrowing:** `provider: 'stub' | 'openai'` is a literal union. Future R1.3.x `createLocalEmbedder` (DEFERRED per Blueprint EC-7) will extend the union to `'stub' | 'openai' | 'local'` (EC-6 documented in plan). Document this in the JSDoc on the field.
- **`readonly` semantics:** The fields are part of the structural interface contract — implementers must SET them at construction time. Stub sets `'stub'`/`'stub'`; OpenAI sets `'openai'`/`<resolved model>`.
- **Backward compat:** Existing R0.3 helper `stubEmbed(text): number[]` at `src/embedders/stub-embedder.ts:59-61` remains a named export (does NOT satisfy Embedder; backward compat untouched).
- **EC-1 absorbed (atomicity per D6):** T1.1 commit MUST include factory + e2e adapter updates simultaneously. Splitting leaves `develop` with red typecheck. R1.4.x.1 T2.1 precedent applied.

#### Tasks
1. Edit `src/embedders/types.ts` adding 2 fields to the `Embedder` interface, with JSDoc citing R0.2 schema unique index `(chunk_id, provider, model)`.
2. Update the JSDoc header in `src/embedders/types.ts` to note the new fields' purpose (schema labeling).
3. Add or update unit-test asserting interface shape (the test ALREADY exists at `src/embedders/__tests__/types.test.ts` if so; otherwise create RED).

#### TDD
```
RED:    embedder_interface_exposes_provider_field() — assert that a concrete embedder satisfies `embedder.provider` typed as 'stub' | 'openai'
RED:    embedder_interface_exposes_model_field() — assert that a concrete embedder satisfies `embedder.model` typed as string
GREEN:  Add 2 readonly fields to Embedder interface in src/embedders/types.ts
REFACTOR: Update JSDoc header to note schema labeling purpose
VERIFY: npm test -- src/embedders/__tests__/types.test.ts
```

#### Acceptance Criteria
- [ ] `src/embedders/types.ts` declares `readonly provider: 'stub' | 'openai'` and `readonly model: string` on Embedder interface
- [ ] TypeScript narrowing works: `if (e.provider === 'openai') { ... }` compiles
- [ ] Pass: lint — `npm run lint -- src/embedders/types.ts` zero warnings
- [ ] Pass: typecheck — `npm run typecheck` zero errors

#### DoD
- [ ] Interface fields declared with JSDoc
- [ ] Unit test green
- [ ] Lint + typecheck clean
- [ ] File size ≤ 500 LoC (`src/embedders/types.ts` ~90 LoC after change — well within budget)

---

### T1.2 — Update `createStubEmbedder` to expose `provider='stub'` + `model='stub'`

#### Objective
Make `createStubEmbedder` honor the bumped Embedder contract from T1.1.

#### Evidence
T1.1 introduces 2 required fields; without T1.2 + T1.3 the build breaks. Stub embedder is deterministic and has no concept of "model" — value `'stub'` is the honest label.

#### Files to edit
```
src/embedders/stub-embedder.ts — return object now includes provider: 'stub' + model: 'stub'
src/embedders/__tests__/stub-embedder.test.ts — RED + assertion for new fields
tests/integration/embedders/stub-embedder.test.ts — TOUCH: add 1 assertion `embedder.provider === 'stub' && embedder.model === 'stub'`
```

#### Deep file dependency analysis
- `src/embedders/stub-embedder.ts` lines 74-84 declare the return object literal. Need to add 2 fields. Zero impact on `seededVector`, `stubEmbed`, `STUB_DIM` exports.

#### Deep Dives
- Stub provider value: `'stub'` literal.
- Stub model value: also `'stub'` — there is no underlying model. Alternative `'stub-1536'` was considered (includes dim) but is misleading — the dim is opts.dimensions and varies. Honest label is `'stub'`.

#### Tasks
1. Edit return object in `createStubEmbedder` to include `provider: 'stub' as const` + `model: 'stub'`.
2. Update unit test to assert new fields.
3. Update integration test at `tests/integration/embedders/stub-embedder.test.ts` to assert new contract.

#### TDD
```
RED:    createStubEmbedder_exposes_provider_stub() — `createStubEmbedder().provider === 'stub'`
RED:    createStubEmbedder_exposes_model_stub() — `createStubEmbedder().model === 'stub'`
GREEN:  Add `provider: 'stub' as const, model: 'stub'` to return object
REFACTOR: None expected
VERIFY: npm test -- src/embedders/__tests__/stub-embedder.test.ts
```

#### Acceptance Criteria
- [ ] `createStubEmbedder({}).provider === 'stub'`
- [ ] `createStubEmbedder({}).model === 'stub'`
- [ ] Existing 6 unit tests still PASS
- [ ] Existing integration test asserts the 2 new fields
- [ ] Pass: lint — `npm run lint -- src/embedders/stub-embedder.ts` zero warnings

#### DoD
- [ ] All tests green
- [ ] Lint + typecheck clean
- [ ] Coverage on `stub-embedder.ts` unchanged (~100%)

---

### T1.3 — Update `createOpenAIEmbedder` to expose `provider='openai'` + `model=<resolved>`

#### Objective
Make `createOpenAIEmbedder` honor the bumped Embedder contract from T1.1.

#### Evidence
Same as T1.2; openai embedder already resolves the model name at construction time (`src/embedders/openai-embedder.ts:161` `const model = opts.model ?? 'text-embedding-3-small'`) — we just need to expose it.

#### Files to edit
```
src/embedders/openai-embedder.ts — return object now includes provider: 'openai' + model: <resolved>
src/embedders/__tests__/openai-embedder.test.ts — RED + assertions
tests/integration/embedders/openai-embedder.test.ts — TOUCH: add 1 assertion
```

#### Deep file dependency analysis
- `src/embedders/openai-embedder.ts:198-end` declares the return object literal. The resolved `model` variable is already in scope at construction time. Adding `provider: 'openai' as const, model` to the return is trivial.

#### Deep Dives
- The resolved model is always one of `OpenAIEmbeddingModel` keys (e.g., `text-embedding-3-small`, `text-embedding-3-large`, `text-embedding-ada-002`). Stored as string per interface contract.
- Tests should use `vi.mock` or DI'd client; `OPENAI_API_KEY` env-gating preserved per R1.3 precedent.

#### Tasks
1. Edit return object in `createOpenAIEmbedder` (line ~198) to include `provider: 'openai' as const, model`.
2. Update 1-2 unit tests asserting the new fields.
3. Update integration test asserting new contract.

#### TDD
```
RED:    createOpenAIEmbedder_exposes_provider_openai() — `createOpenAIEmbedder({apiKey:'sk-test'}).provider === 'openai'`
RED:    createOpenAIEmbedder_exposes_model_resolved() — `createOpenAIEmbedder({apiKey:'sk-test',model:'text-embedding-3-large'}).model === 'text-embedding-3-large'`
GREEN:  Add `provider: 'openai' as const, model` to return object
REFACTOR: None expected
VERIFY: npm test -- src/embedders/__tests__/openai-embedder.test.ts
```

#### Acceptance Criteria
- [ ] `createOpenAIEmbedder({apiKey:'sk-test'}).provider === 'openai'`
- [ ] `createOpenAIEmbedder({apiKey:'sk-test',model:'text-embedding-3-large'}).model === 'text-embedding-3-large'`
- [ ] Default model `'text-embedding-3-small'` when opts.model omitted
- [ ] Existing 12 unit tests still PASS
- [ ] Pass: lint zero warnings

#### DoD
- [ ] All tests green
- [ ] Lint + typecheck clean
- [ ] Coverage on `openai-embedder.ts` unchanged

---

### T1.4 — Update `src/pipeline/ingest.ts` to consume `deps.embedder.provider` + `deps.embedder.model`

#### Objective
Remove the hardcoded `'stub'` + `'pipeline'` literals from the embeddings INSERT and read them from the injected embedder.

#### Evidence
F-arch-1 CRITICAL evidence: lines 65-76 of `src/pipeline/ingest.ts`. After T1.1-T1.3 land, the interface bump makes `deps.embedder.provider` + `deps.embedder.model` available; thread them into INSERT params.

#### Files to edit
```
src/pipeline/ingest.ts — replace 'stub' + 'pipeline' literals at lines 71-72 with deps.embedder.provider + deps.embedder.model
src/pipeline/__tests__/ingest.test.ts — RED test asserting INSERT params include real provider/model values
```

#### Deep file dependency analysis
- The `insertChunksAndEmbeddings` function (lines 38-78) is private. Need to accept embedder identity as additional parameter OR import it from `deps` closure inside `ingestImpl`. Simplest path: pass `embedder.provider` + `embedder.model` as 2 additional args to `insertChunksAndEmbeddings`, OR pass the full `embedder` reference. Choose passing `(provider, model)` as 2 string args — narrowest signature.

#### Deep Dives
- The INSERT statement at line 67 has `provider` and `model` columns at positions $3, $4 — values come from the binding array at indices 2, 3 (lines 71-72). Replace literals.
- `insertChunksAndEmbeddings` current signature: `(client, docId, collectionId, fragments, vectors)`. New signature: `(client, docId, collectionId, fragments, vectors, provider, model)`. Order chosen to keep the data flow (ids → collection → fragments → vectors → identity) readable.

#### Tasks
1. Extend `insertChunksAndEmbeddings` signature with 2 string args.
2. Pass `deps.embedder.provider` + `deps.embedder.model` from `ingestImpl` call site (line ~146).
3. Replace lines 71-72 literals with the new args.
4. Update unit test mocking the embedder to expose `provider: 'openai', model: 'text-embedding-3-small'` and assert `client.query` is called with those values in the INSERT params.
5. **EC-4 absorbed:** Extend `createAnswerPipeline` eager validation (`src/pipeline/index.ts:21-33`) to verify `typeof deps.embedder.provider === 'string'` and `typeof deps.embedder.model === 'string'` (defense against consumer-supplied `embedder` mutated via `as any`). Throw `PipelineError` with helpful message if either is missing.

#### TDD
```
RED:    ingest_persists_embedder_provider_in_DB() — mock embedder with provider='openai'; assert client.query call args include 'openai' at $3
RED:    ingest_persists_embedder_model_in_DB() — mock embedder with model='text-embedding-3-large'; assert client.query call args include 'text-embedding-3-large' at $4
RED:    createAnswerPipeline_throws_on_embedder_without_provider_field() — pass `{...realEmbedder, provider: undefined as any}` deps; assert createAnswerPipeline(deps) throws PipelineError (EC-4 absorbed)
RED:    createAnswerPipeline_throws_on_embedder_without_model_field() — same as above for model (EC-4 absorbed)
GREEN:  Extend insertChunksAndEmbeddings signature; thread deps.embedder.provider/.model; replace hardcoded literals; extend createAnswerPipeline eager validation per EC-4
REFACTOR: Consider extracting a struct `EmbedderIdentity { provider, model }` if the signature gets unwieldy — defer per Rule 11 unless 3+ args needed
VERIFY: npm test -- src/pipeline/__tests__/ingest.test.ts src/pipeline/__tests__/index.test.ts
```

#### Acceptance Criteria
- [ ] `src/pipeline/ingest.ts:65-76` no longer contains literal `'stub'` or `'pipeline'` at the INSERT params
- [ ] `insertChunksAndEmbeddings` signature extended honestly (2 new args)
- [ ] All 10 existing unit tests still PASS (with mock embedder updated to expose provider/model)
- [ ] 2 NEW RED tests added per TDD section above (12 total now)
- [ ] Pass: lint + typecheck zero issues
- [ ] Pass: cyclomatic complexity unchanged on `insertChunksAndEmbeddings`

#### DoD
- [ ] All tests green
- [ ] No regressions in integration test
- [ ] File `src/pipeline/ingest.ts` still ≤ 500 LoC (currently 181)

---

### T1.5 — Add integration scenario asserting DB row reflects embedder identity

#### Objective
End-to-end proof that the F-arch-1 fix is wired correctly — a real ingest against pgvector persists `embeddings.provider` + `embeddings.model` matching the injected embedder.

#### Evidence
T1.4 fix is verifiable via unit tests, but integration coverage (DB-level assertion) closes the cycle-implement wiring triad pillar (b).

#### Files to edit
```
tests/integration/pipeline/e2e.test.ts — TOUCH: 1 new it() scenario asserting DB row matches embedder identity
```

#### Deep file dependency analysis
- The e2e test already creates a `createTestEmbedder()` adapter (line 60-69). With T1.1 the adapter needs to expose `provider: 'stub'` + `model: 'stub-test'` (or similar honest value). Add a scenario after ingest that SELECTs from `embeddings` and asserts the columns.

#### Deep Dives
- SELECT query: `SELECT provider, model FROM embeddings WHERE chunk_id IN (SELECT id FROM chunks WHERE document_id = $1) LIMIT 1`.
- Assert: `row.provider === embedder.provider && row.model === embedder.model`.

#### Tasks
1. Update `createTestEmbedder()` to expose `provider: 'stub' as const, model: 'stub-test'`.
2. Add new `it('embeddings DB row reflects injected embedder identity (F-arch-1 fix)', ...)` scenario.
3. After `pipeline.ingest(...)`, run SELECT against the test pool and assert the columns.

#### TDD
```
RED:    embeddings_row_provider_matches_injected_embedder() — DB assertion
RED:    embeddings_row_model_matches_injected_embedder() — DB assertion (combined in same it())
GREEN:  No code change required (T1.4 already implements; this is the integration proof)
REFACTOR: None expected
VERIFY: npm run test:integration -- tests/integration/pipeline/e2e.test.ts
```

#### Acceptance Criteria
- [ ] New scenario added to `tests/integration/pipeline/e2e.test.ts`
- [ ] Scenario passes against `THEORAG_PG_URI`-pointed pgvector
- [ ] Existing 6 scenarios still PASS (no regressions)
- [ ] `createTestEmbedder()` adapter exposes `provider` + `model` honestly

#### DoD
- [ ] Integration scenario green
- [ ] Goal SMART (a)+(b)+(c) scenarios unchanged
- [ ] Existing pipeline e2e ratio 6→7 it() blocks

---

## Phase 2: 4 MAJOR fixes (parallel after Phase 1)

**Objective:** Resolve the 4 MAJOR caveats with surgical fixes. Each task is independent and can be implemented in any order after Phase 1 closes.

### T2.1 — F-arch-2: Make `IngestInput.collection_id` REQUIRED

#### Objective
Drop the `DEFAULT_COLLECTION_ID` sentinel; require `collection_id` at the type system level.

#### Evidence
F-arch-2 evidence: `src/pipeline/ingest.ts:80` `const DEFAULT_COLLECTION_ID = 'col_default'` — violates `IdSchema('col')` shape; would FK-fail in production without explicit collection.

#### Files to edit
```
src/pipeline/types.ts — IngestInput.collection_id becomes required (drop `?`)
src/pipeline/ingest.ts — drop DEFAULT_COLLECTION_ID const + the `?? DEFAULT_COLLECTION_ID` fallback at line ~88
src/pipeline/__tests__/ingest.test.ts — RED test asserting TS error if collection_id omitted (compile-time only — verify via tsc isolation) + runtime guard test
```

#### Deep file dependency analysis
- `IngestInput.collection_id: string` (NOT `string?`) — TS compile-time enforcement.
- Runtime guard: at top of `ingestImpl`, throw `PipelineError` if `input.collection_id` is empty string or undefined (defensive — caller may have used `as any`).
- Integration test at `tests/integration/pipeline/e2e.test.ts` already supplies `collection_id` explicitly (line 126); no test breakage.

#### Tasks
1. Edit `src/pipeline/types.ts` to make `collection_id: string` required.
2. Edit `src/pipeline/ingest.ts` to drop `DEFAULT_COLLECTION_ID` + fallback. Add runtime guard.
3. Add RED unit test for empty-string collection_id.

#### TDD
```
RED:    ingest_throws_PipelineError_on_empty_collection_id() — assert PipelineError with context.collection_id = ''
GREEN:  Add runtime guard + drop default
REFACTOR: None expected
VERIFY: npm test -- src/pipeline/__tests__/ingest.test.ts
```

#### Acceptance Criteria
- [ ] `IngestInput.collection_id` is `string` (not optional) in types.ts
- [ ] `DEFAULT_COLLECTION_ID` removed from ingest.ts
- [ ] Runtime guard throws `PipelineError` with helpful message
- [ ] Integration tests still PASS (e2e already supplies collection_id)
- [ ] Pass: typecheck (TS error if a fake consumer omits collection_id)

#### DoD
- [ ] All tests green
- [ ] CHANGELOG entry pre-staged for T3.2

---

### T2.2 — F-arch-11: Drop `as never` double-casts in ingest.ts

#### Objective
Honest typing: replace `as never` with direct assignment + JSDoc documenting `TIn=unknown` contract.

#### Evidence
F-arch-11 evidence: `src/pipeline/ingest.ts:107-114` — `deps.loader.load(input.source as never)` and `deps.chunker.chunk(loaded as AsyncIterable<never>)`.

#### Files to edit
```
src/pipeline/ingest.ts — drop both `as never` casts; the LHS types remain explicit
src/pipeline/types.ts — JSDoc on PipelineDeps.loader noting TIn=unknown contract
```

#### Deep file dependency analysis
- `PipelineDeps.loader: Loader<unknown>` already widens TIn to unknown. The `as never` was overcompensating. Direct call `deps.loader.load(input.source)` will require `input.source` to satisfy `unknown` — which TS narrows automatically since the field type is `unknown` (per IngestInput).

#### Tasks
1. Drop `as never` from line 107-108.
2. Drop `as AsyncIterable<never>` from line 112-114.
3. Update JSDoc on `PipelineDeps.loader` documenting that concrete loaders validate input shape at runtime.

#### TDD
```
RED:    ingest_compiles_without_never_casts() — TS compile assertion (typecheck passes after edit)
GREEN:  Drop the 2 casts; rely on the wider Loader<unknown> signature
REFACTOR: JSDoc clarity
VERIFY: npm run typecheck
```

#### Acceptance Criteria
- [ ] `grep "as never" src/pipeline/ingest.ts` returns 0 matches
- [ ] Typecheck clean
- [ ] All existing tests still PASS

#### DoD
- [ ] Lint + typecheck clean
- [ ] Zero behavior change in tests

---

### T2.3 — F-dom-1: Ingest catch unwraps `LoaderError` / `ChunkerError` / `EmbedderError`

#### Objective
Restore parity with `query.ts` + `answer.ts` typed-error unwrap.

#### Evidence
F-dom-1 evidence: `src/pipeline/ingest.ts:173-180` currently only unwraps `PipelineError`. Sibling pipelines unwrap their respective domain errors per Inquebrável Rule 8.

#### Files to edit
```
src/pipeline/ingest.ts — extend catch block to also pass through 3 domain errors
src/pipeline/__tests__/ingest.test.ts — RED test asserting LoaderError propagates unwrapped
```

#### Deep file dependency analysis
- The 3 error classes are exported from `src/loaders/types.ts` (`LoaderError`), `src/chunkers/types.ts` (`ChunkerError`), `src/embedders/types.ts` (`EmbedderError`). Currently imported? Check — they need import statements in `ingest.ts`. Use `instanceof Error && e.name === 'XxxError'` per existing pattern in query.ts:35-39.

#### Tasks
1. Edit ingest.ts catch block to add 3 unwrap conditions (mirror query.ts pattern).
2. Add RED test asserting LoaderError propagates unwrapped.

#### TDD
```
RED:    ingest_propagates_LoaderError_unwrapped() — mock loader throws LoaderError; assert caught error has name === 'LoaderError', NOT 'PipelineError'
GREEN:  Add: if (e instanceof Error && (e.name === 'LoaderError' || e.name === 'ChunkerError' || e.name === 'EmbedderError')) throw e;
REFACTOR: None expected
VERIFY: npm test -- src/pipeline/__tests__/ingest.test.ts
```

#### Acceptance Criteria
- [ ] Catch block matches `query.ts:35-39` pattern (extended for 3 error types)
- [ ] RED test for LoaderError passes
- [ ] Existing 10+2 tests still PASS

#### DoD
- [ ] All tests green
- [ ] Lint + typecheck clean

---

### T2.4 — F-tests-1+2 / F-xval-1: ADR-DEFER + JSDoc fix + R1.5 plan amendment

#### Objective
Honor ADR D5 by amending R1.5 plan v1.1 → v1.2 with explicit ADR-DEFER for the 2 declared integration test files; remove dangling JSDoc reference in `openai-llm-provider.ts`.

#### Evidence
F-tests-1+2 / F-xval-1 — see ADR D5 above for the rationale.

#### Files to edit
```
src/llm-providers/openai-llm-provider.ts — JSDoc lines 24-25: replace path with src/llm-providers/__tests__/openai-llm-provider.test.ts (unit test path)
.claude/knowledge-base/plans/r1-5-pipeline-orchestrator-plan.md — v1.1 → v1.2: amend `## Integration Tests > NEW integration tests` sub-table with ADR-DEFER rows pointing at this slice's ADR D5
```

#### Deep file dependency analysis
- The R1.5 plan is in `.claude/knowledge-base/plans/` (active). Per `audit-trail-rotation.md`, active plans live there until PR merge; only after merge is the plan moved to `completed/`. Amending in place is honest.
- The amendment lines: in the `### NEW integration tests this plan ADDS` table, replace the 2 stub/openai rows with a `(deferred — see r1-5-x-pipeline-review-caveats ADR D5)` cell + rationale. Bump the document header version to v1.2 with changelog note.

#### Tasks
1. Edit JSDoc in `src/llm-providers/openai-llm-provider.ts:24-25` — replace path.
2. Edit `r1-5-pipeline-orchestrator-plan.md` v1.1 → v1.2 with ADR-DEFER amendment + changelog note in header.
3. **EC-2 absorbed:** Run `bash .claude/scripts/attest-plan.sh r1-5-pipeline-orchestrator` IMMEDIATELY after the v1.2 amendment, in the SAME commit. Updates `.claude/.attestations/r1-5-pipeline-orchestrator.sha256` to match the new file SHA. Without this, future prompts referencing R1.5 trigger tamper warnings + block plan-data injection.
4. No new RED test needed (this is documentation correction); existing unit tests already PASS unchanged.

#### TDD
```
RED:    None — documentation-only change
GREEN:  Edit files
REFACTOR: None expected
VERIFY: grep 'tests/integration/llm-providers' src/llm-providers/openai-llm-provider.ts → 0 matches (dangling reference removed)
```

#### Acceptance Criteria
- [ ] `grep 'tests/integration/llm-providers' src/llm-providers/openai-llm-provider.ts` returns 0
- [ ] R1.5 plan v1.2 header notes ADR D5 amendment
- [ ] `## Integration Tests > NEW integration tests` sub-table reflects the deferral
- [ ] `.claude/.attestations/r1-5-pipeline-orchestrator.sha256` updated to match v1.2 SHA (EC-2 absorbed)
- [ ] All existing tests still PASS

#### DoD
- [ ] JSDoc edit committed
- [ ] R1.5 plan amendment committed
- [ ] CHANGELOG entry pre-staged for T3.2

---

## Phase 3: Validation + Documentation

**Objective:** Wire the dogfood gate; bump CHANGELOG; bump R1.5 plan.

### T3.1 — Dogfood gate script `scripts/dogfood-r1-5-review-caveats.sh`

#### Objective
Behavioral gate proving all 5 caveats absorbed per Goal SMART metric.

#### Evidence
Goal SMART requires `r1_5_review_caveats_absorbed == 5`. Script counts anchored evidence — 5 distinct verifications.

#### Files to edit
```
scripts/dogfood-r1-5-review-caveats.sh — (NEW) per R1.4.x.1 precedent shape
.claude/knowledge-base/dogfood/evidence/r1-5-x-pipeline-review-caveats.json — gitignored evidence file
```

#### Deep file dependency analysis
- Script greps + runs targeted tests:
  1. F-arch-1: grep `src/pipeline/ingest.ts` for `'stub'` literal at line 71 → expect 0 matches (with anchor `(provider|model).*'stub'.*pipeline`)
  2. F-arch-2: grep `src/pipeline/ingest.ts` for `DEFAULT_COLLECTION_ID` → expect 0 matches
  3. F-arch-11: grep `src/pipeline/ingest.ts` for `as never` → expect 0 matches
  4. F-dom-1: grep ingest.ts catch block for `'LoaderError'.*'ChunkerError'.*'EmbedderError'` (or similar 3-name pattern) → expect 1+ match
  5. F-tests-1+2 / F-xval-1: grep `src/llm-providers/openai-llm-provider.ts` for `'tests/integration/llm-providers'` → expect 0 (dangling reference removed)
- Then run behavioral suites: `npm test -- src/pipeline src/embedders` + `npm run test:integration -- tests/integration/pipeline tests/integration/embedders` to ensure green.
- Emit JSON evidence with count + list of caveats absorbed.

#### Tasks
1. Write the bash script following R1.4.x.1 precedent (`scripts/dogfood-review-caveats-cleanup.sh`).
2. Run it manually to validate metric == 5.
3. Update `.gitignore` if needed (evidence path).

#### TDD
```
RED:    bash scripts/dogfood-r1-5-review-caveats.sh runs and exits non-zero before any T1.* lands (no caveats absorbed)
GREEN:  After T1.* + T2.* completes, script exits 0 with metric=5
REFACTOR: None expected
VERIFY: bash scripts/dogfood-r1-5-review-caveats.sh
```

#### Acceptance Criteria
- [ ] Script runs end-to-end without error after T1.* + T2.* land
- [ ] Emits `{ "r1_5_review_caveats_absorbed": 5, "absorbed": ["F-arch-1", "F-arch-2", "F-arch-11", "F-dom-1", "F-tests-1+2"] }` to evidence path
- [ ] Refuses silent skip — `THEORAG_PG_URI` mandatory for behavioral runs (R1.4.x.2 dogfood-script precedent)

#### DoD
- [ ] Script executable + linted (`shellcheck` clean)
- [ ] Evidence file gitignored

---

### T3.2 — CHANGELOG entry + R1.5 plan archive note + Final Phase Integration Validation

#### Objective
Document all 5 caveats absorbed in CHANGELOG `[Unreleased]`; reference R1.5 plan v1.2 amendment.

#### Evidence
Inquebrável Rule 6 mandates CHANGELOG entries for consumer-visible changes. The Embedder interface bump + IngestInput collection_id requirement are both consumer-visible breaking changes (even if 0 external consumers today).

#### Files to edit
```
CHANGELOG.md — [Unreleased] entries under Added (T1.* surfaces) + Changed (T2.* surfaces)
```

#### Deep file dependency analysis (EC-5 absorbed)
- `Changed` section: `Embedder` interface adds 2 readonly fields; `IngestInput.collection_id` now required; `ingest.ts` no longer hardcodes provider/model; **ADR-DEFER acknowledgement for tests/integration/llm-providers/ moved here** per Keep a Changelog canonical sections (Inquebrável Rule 6 — Added/Changed/Deprecated/Removed/Fixed/Security only).
- `Fixed` section: F-arch-1 schema-honesty defect; F-dom-1 error unwrap parity; dangling JSDoc reference; F-arch-11 type-safety casts dropped.
- (No "Documentation" section — not Keep-a-Changelog canonical; EC-5 absorbed.)

#### Tasks
1. Pre-write grep `[Unreleased]` to confirm only the slice's new lines land (R1.4.x.1 EC-6 precedent).
2. Append entries to `Added` / `Changed` / `Fixed` / `Documentation` per Keep a Changelog.
3. Run Final Phase Integration Validation: `npm test && npm run typecheck && npm run lint && npm run test:integration && bash scripts/dogfood-r1-5-review-caveats.sh`.
4. Confirm all 3 prior dogfood gates (R1.4.x, R1.4.x.1, R1.4.x.2) still PASS.

#### TDD
```
RED:    grep '\[Unreleased\]' CHANGELOG.md — confirm section exists; pre-existing entries unchanged
GREEN:  Edit CHANGELOG.md
REFACTOR: None expected
VERIFY: head -50 CHANGELOG.md
```

#### Acceptance Criteria
- [ ] CHANGELOG entries land in `[Unreleased]` under correct categories
- [ ] Final Phase Integration Validation gates all PASS
- [ ] Dogfood gate metric == 5
- [ ] Prior 6 dogfood gates STILL PASS (no regressions)
- [ ] Pass: lint + typecheck zero issues

#### DoD
- [ ] CHANGELOG idempotent (re-running grep shows entries persist)
- [ ] All quality gates green
- [ ] `develop` ready for PR `develop → main`

---

## Coverage Matrix

| # | Gap / Requirement | Task(s) | Resolution |
|---|---|---|---|
| 1 | F-arch-1 CRITICAL — hardcoded provider/model | T1.1 + T1.2 + T1.3 + T1.4 + T1.5 | Embedder interface bumped with `provider` + `model` readonly fields; both factories expose them; pipeline ingest threads them into INSERT; integration scenario asserts DB row matches |
| 2 | F-arch-2 MAJOR — DEFAULT_COLLECTION_ID FK risk | T2.1 | `IngestInput.collection_id` REQUIRED at TS + runtime; default sentinel dropped |
| 3 | F-arch-11 MAJOR — `as never` casts | T2.2 | Casts dropped; `Loader<unknown>` widening already provides type safety; JSDoc updated |
| 4 | F-dom-1 MAJOR — ingest catch wraps Loader/Chunker/Embedder | T2.3 | Catch block extended to unwrap 3 domain errors mirror query.ts/answer.ts |
| 5 | F-tests-1+2 / F-xval-1 MAJOR — 2 declared integration files missing | T2.4 | ADR-DEFER D5 documented; R1.5 plan v1.1 → v1.2 amended; dangling JSDoc reference removed |
| 6 | Goal SMART metric measurement | T3.1 | Dogfood gate script emits evidence with metric == 5 |
| 7 | CHANGELOG hygiene | T3.2 | `[Unreleased]` entries land for all 5 caveats |
| 8 | Final Phase Integration Validation | T3.2 | All quality gates pass; 6 prior dogfood gates STILL PASS |

**Coverage: 8/8 gaps covered (100%)**

## Global Definition of Done

- [ ] All Phase 1 (5 tasks) + Phase 2 (4 tasks) + Phase 3 (2 tasks) completed
- [ ] All tests passing — `npm test` green (contract suite + 7 new unit tests added)
- [ ] All integration tests passing — `npm run test:integration` green (1 new e2e scenario added + 2 embedder integration assertions)
- [ ] Zero TypeScript errors — `npm run typecheck`
- [ ] Zero lint warnings — `npm run lint`
- [ ] File-size budget respected — `src/pipeline/ingest.ts` ≤ 500 LoC (currently 181 → ~190 after T1.4); `src/embedders/types.ts` ≤ 500 LoC (currently 87 → ~95 after T1.1)
- [ ] CHANGELOG.md updated under `[Unreleased]` (Inquebrável Rule 6) — Added: dogfood gate; Changed: Embedder interface bump + IngestInput.collection_id required + ADR-DEFER acknowledgement for tests/integration/llm-providers/ (EC-5 absorbed); Fixed: 5 caveats absorbed
- [ ] Backward compatibility surfaced honestly: `Embedder` interface gains 2 fields (no external implementers today; 2 in-tree factories updated atomically). `IngestInput.collection_id` is breaking but 0 consumers today.
- [ ] **Runtime-metric proof** — `r1_5_review_caveats_absorbed == 5` observed in 3 deterministic runs via `scripts/dogfood-r1-5-review-caveats.sh`
- [ ] **R1.5 plan v1.1 → v1.2 amended** with ADR-DEFER D5 (T2.4)
- [ ] **Plan archived** — after `/review` returns READY_TO_MERGE AND PR merged to `main`, move `.claude/knowledge-base/plans/r1-5-x-pipeline-review-caveats-plan.md` to `.claude/knowledge-base/plans/completed/`. 

## Final Phase: Integration Validation (MANDATORY)

### Execution

```
npm test                        # 280 + 7 new = 287 expected
npm run test:integration        # 228 + 1 new = 229 expected
npm run typecheck               # 0 errors
npm run lint                    # 0 warnings
bash scripts/dogfood-r1-5-review-caveats.sh   # metric=5
bash scripts/dogfood-pipeline-e2e.sh          # R1.5 STILL PASS metric=3
bash scripts/dogfood-hnsw-verification.sh     # R1.4.x.2 STILL PASS
bash scripts/dogfood-review-caveats-cleanup.sh # R1.4.x.1 STILL PASS
bash scripts/dogfood-retrievers-hardening.sh  # R1.4.x STILL PASS
bash scripts/dogfood-embeddings.sh            # R1.3 STILL PASS
bash scripts/dogfood-chunks-within-token-budget.sh # R1.2 STILL PASS
bash scripts/dogfood-loaded-chunks.sh         # R1.1 STILL PASS
```

### Acceptance Criteria

- [ ] All test suites green
- [ ] Coverage on `src/pipeline/ingest.ts` + `src/embedders/{stub,openai}-embedder.ts` + `src/embedders/types.ts` ≥ 90% (critical paths: 100%)
- [ ] Zero TypeScript errors
- [ ] Zero lint warnings
- [ ] Runtime-metric proof — `r1_5_review_caveats_absorbed == 5` non-zero
- [ ] All 6 prior dogfood gates STILL PASS

### If Validation Fails

1. Identify failures caused by this plan vs pre-existing (`brand/` untracked is pre-existing, unrelated).
2. Fix all plan-caused failures before declaring plan complete.
3. Re-run validation chain.
