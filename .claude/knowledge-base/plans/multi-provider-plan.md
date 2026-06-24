---
slug: multi-provider
milestone_id: M7
created_at: 2026-06-24
goal: Add an Anthropic LlmProvider + a Cohere Embedder behind the existing DIP ports and extend the selection helpers — proven by green `pnpm -r test` incl. an M2 eval-parity run with the Anthropic provider injected.
---

# Plan: Multi-provider (Anthropic LLM + Cohere embedder) — M7

> **v1.1** (2026-06-24) — absorbs `/edge-case-plan` items (see below).

## Goal

Add an Anthropic `LlmProvider` adapter and a Cohere `Embedder` adapter behind theo-rag's existing DIP ports, extend `selectLlmProvider`/`selectEmbedder` to choose them via env (OpenAI default preserved), and guard against embedder-identity mismatch — proven by a green `pnpm -r test` including an M2 eval-harness parity run with the Anthropic provider injected (no faithfulness regression).

## Context

ROADMAP.md § M7 removes single-vendor (OpenAI) lock-in — the #1 strategic gap. The DISCOVER cycle produced `knowledge-base/discoveries/blueprints/multi-provider-blueprint.md` (SHIPPABLE 99.7), which resolved: the Anthropic-Messages → `LlmProvider` mapping (system extraction, required `max_tokens`, content-block join, `stop_reason`→`finishReason`, `input/output_tokens`→usage), the Cohere-embed → `Embedder` mapping (asymmetric `search_query`/`search_document`, `provider`-union extension), the embedding-consistency guard, and the fact that selection helpers ALREADY exist (extend, not create). This plan implements the blueprint's 6 Recommendations.

Decisions resolved upstream (blueprint ADRs, re-expressed as this plan's ADRs D1–D3):
- **mirror-and-extend** — adapters mirror the OpenAI factory shape; extend the existing `selectLlmProvider`/`selectEmbedder` (→ D1).
- **one-new-embedder** — Cohere only in V1; Voyage documented as the alternative (→ D2).
- **consistency-guard** — a collection is bound to one embedder identity; mismatch → clear error, never silent wrong retrieval (→ D3).

## Baseline Context

### Files that will be touched

| File | LoC today | Role |
|---|---|---|
| `packages/core/src/domain/llm-providers/anthropic-llm-provider.ts` (NEW) | 0 | Anthropic `LlmProvider` adapter (mirrors `openai-llm-provider.ts`) |
| `packages/core/src/domain/llm-providers/anthropic-llm-provider.test.ts` (NEW) | 0 | Unit tests vs a fake Anthropic client |
| `packages/core/src/domain/llm-providers/index.ts` | ~30 | Export the new factory + options type |
| `packages/core/src/domain/embedders/cohere-embedder.ts` (NEW) | 0 | Cohere `Embedder` adapter (mirrors `openai-embedder.ts`) |
| `packages/core/src/domain/embedders/cohere-embedder.test.ts` (NEW) | 0 | Unit tests vs a fake Cohere client |
| `packages/core/src/domain/embedders/types.ts` | ~80 | Extend `provider` union `'stub'\|'openai'` → add `'cohere'` (lines 38, 70) |
| `packages/core/src/domain/embedders/index.ts` | ~32 | Export the new factory + options type |
| `packages/api/src/server/providers/llm-provider-selection.ts` | ~25 | Extend with the `THEORAG_LLM_PROVIDER=anthropic` branch |
| `packages/api/src/server/providers/embedder-selection.ts` | ~22 | Extend with the `THEORAG_EMBEDDER_PROVIDER=cohere` branch |
| `packages/api/src/server/providers/llm-provider-selection.test.ts` | exists | Add anthropic-branch cases |
| `packages/api/src/server/providers/embedder-selection.test.ts` (NEW if absent) | ? | Add cohere-branch cases |
| `packages/core/src/domain/embedders/embedder-identity.ts` (NEW) | 0 | Pure helper: compare configured embedder `(provider, model)` vs a collection's stored identity (D3 guard) |

### Reference (read-only) — verified

| Reference | path:line | Proves |
|---|---|---|
| Anthropic `Message` / `stop_reason` / `Usage` / `max_tokens` / `system` | `knowledge-base/references/anthropic-sdk/src/resources/messages/messages.ts:1006,1093,1558,1560,2313,2898,3040` | the LLM mapping |
| Cohere asymmetric embed | `knowledge-base/references/anythingllm/server/utils/EmbeddingEngines/cohere/index.js:14,23,30,37` | `search_query` vs `search_document` |
| OpenAI adapters to mirror | `packages/core/src/domain/llm-providers/openai-llm-provider.ts:59,134`; `packages/core/src/domain/embedders/openai-embedder.ts:45,179` | factory + injected-client test seam shape |

### Current callers / dependents — verified

| Symbol | path:line | Used by |
|---|---|---|
| `selectLlmProvider` (OpenAI-or-stub) | `packages/api/src/server/providers/llm-provider-selection.ts` | composition root; feeds grader (M0) + query-rewriter (M1) which consume `LlmProvider` |
| `selectEmbedder` (OpenAI-or-stub) | `packages/api/src/server/providers/embedder-selection.ts` | composition root; ingest + retrieval embedding |
| `Embedder.provider` union | `packages/core/src/domain/embedders/types.ts:38,70` | persisted to `embeddings.provider` (unique `(chunk_id, provider, model)`) |

### Domain glossary

- **`LlmProvider`** — DIP port: `generate(messages, opts) → LlmResponse`; optional `generateStream`.
- **`Embedder`** — DIP port: `embed`/`embedBatch`; exposes `provider` + `model` identity.
- **Embedder identity** — the `(provider, model, dimensions)` tuple a collection's chunks were embedded with; vectors are only comparable within one identity.
- **selection helper** — composition-root function picking the concrete provider from env (OpenAI default).
- **asymmetric embedding** — Cohere uses a different `inputType` for query (`search_query`) vs document (`search_document`).

### Architecture boundaries affected

Per `rules/architecture.md`: adapters live in the domain (`packages/core/src/domain/...`) behind the existing ports; the composition root (`packages/api/.../providers/*-selection.ts`) injects the concrete. No new layering; the new adapters depend only on their official SDK + the domain port (DIP §2). `embedder-identity.ts` is pure (no I/O).

## Prior Art & Related Work

- Internal blueprint: `knowledge-base/discoveries/blueprints/multi-provider-blueprint.md` (ADRs D1–D3, all 4 corners, SHIPPABLE 99.7).
- Reference: `anthropic-sdk` v0.105.0 (authoritative types) + `anythingllm` (Cohere embed + provider dispatch prior art).
- Internal precedent: the OpenAI adapters + the 6 existing `*-selection.ts` helpers.

## ADRs

### D1 — Adapters mirror the OpenAI factory; extend (not replace) selection helpers

**Decision:** `createAnthropicLlmProvider` / `createCohereEmbedder` mirror the OpenAI factories (options + injected SDK-client test seam + domain-error wrapping); the existing `selectLlmProvider`/`selectEmbedder` get an env-keyed provider branch, OpenAI default preserved.

**Rationale:** DIP (`architecture.md §2`); EC-1 (helpers already exist — extending avoids duplication/rework); consistency with proven adapters; `embedders/types.ts` D2 already REJECTED a universal-proxy abstraction in favor of native impls.

**Alternatives considered:** a new selection layer (rejected — EC-1 duplication); a universal provider proxy (rejected — ports already exist, native impls preferred).

### D2 — One new embedder (Cohere); Voyage documented as the alternative

**Decision:** V1 adds Cohere only.

**Rationale:** prior art + rerank synergy + mature SDK; two embedders at once is YAGNI. The port makes Voyage trivial later.

**Alternatives considered:** Voyage (deferred); both at once (rejected — YAGNI).

### D3 — Collection bound to one embedder identity (consistency guard)

**Decision:** a pure `embedder-identity` helper compares the configured embedder's `(provider, model)` against a collection's stored identity; the retrieval/answer path raises a clear domain error on mismatch — never silent wrong retrieval.

**Rationale:** EC-2 — cross-model vectors are incomparable; the `(chunk_id, provider, model)` unique index already records identity. Correctness > convenience (M0/M2 thesis).

**Alternatives considered:** allow free switching (rejected — silent garbage); auto-re-embed on switch (deferred — expensive migration feature).

## Dependencies

### New — to be introduced

| Package | Version | Ecosystem | Rule 9 rationale | Why this one |
|---|---|---|---|---|
| `@anthropic-ai/sdk` (NEW) | `^0.105.0` | npm | Evaluated: hand-roll the Messages HTTP API (rejected — Rule 9, re-implementing a vendor API); a LangChain wrapper (rejected — heavy, against the native-impl precedent) | Official Anthropic SDK, MIT, authoritative types |
| `cohere-ai` (NEW) | `^8.0.0` | npm | Evaluated: raw fetch to the embed endpoint (rejected — Rule 9); Voyage (deferred — D2) | Official Cohere SDK, MIT, asymmetric-embed support |

### Existing — use as-is

| Package | Version | Why |
|---|---|---|
| `openai` | `^6.x` | OpenAI baseline (unchanged) |
| `vitest`, `typescript`, `eslint` | monorepo | toolchain |

## Dependency Graph

```
P1 (Anthropic LlmProvider adapter, core)  ──┐
P2 (Cohere Embedder adapter + union, core) ─┤  (P1, P2 independent)
                                            ▼
P3 (embedder-identity consistency guard, core)   (needs P2's provider identity)
                                            ▼
P4 (extend selection helpers, api)               (needs P1 + P2 factories exported)
                                            ▼
P5 (Integration Validation: M2 eval parity + env-gated live + deps-audit + pnpm -r)
```

## Phase 1 — Anthropic LlmProvider adapter

### T1.1 — `createAnthropicLlmProvider` mirroring the OpenAI adapter

#### Why this step
**Action:** implement the factory: extract `role:'system'` → top-level `system`; map user/assistant → `messages`; default `max_tokens=4096`; call `client.messages.create`; join `TextBlock.text`; map `stop_reason`→`finishReason`; map `input/output_tokens`→usage; wrap errors in `LlmProviderError`; injected-client test seam.
**Reasoning:** blueprint Q1 mapping + ADR D1. Anthropic's API diverges structurally from OpenAI (system top-level, required max_tokens), so the mapping is the core of this task.

#### Files to edit
- `packages/core/src/domain/llm-providers/anthropic-llm-provider.ts` (NEW), `anthropic-llm-provider.test.ts` (NEW), `index.ts` (export)

#### Deep file dependency analysis
Mirrors `openai-llm-provider.ts:59,134` (options + factory). Imports `@anthropic-ai/sdk`. Implements the `LlmProvider` port (`types.ts:69`).

#### TDD
- **RED (fake Anthropic client):** `test_generate_extracts_system_message_to_top_level_param`; `test_generate_defaults_max_tokens_when_omitted`; `test_generate_joins_text_blocks`; `test_maps_stop_reason_to_finish_reason` (end_turn→stop, max_tokens→length, tool_use→tool_calls, refusal→content_filter); `test_maps_usage_input_output_tokens`; `test_wraps_client_error_in_LlmProviderError`; `test_abort_signal_propagates_unwrapped`.
- **GREEN:** implement.
- **REFACTOR:** extract `mapStopReason` + `mapUsage` pure helpers.

#### Concurrency tests
(none — single-threaded) — stateless per call.

#### Acceptance criteria
- System extraction + `max_tokens` default proven; `assert` the fake client received `system` set and `max_tokens=4096` (`pnpm --filter @usetheo/rag test`).
- stop_reason + usage mappings `equal` the expected `LlmResponse` shape.

#### DoD
- `pnpm --filter @usetheo/rag test` green; typecheck clean.

## Phase 2 — Cohere Embedder adapter

### T2.1 — `createCohereEmbedder` + extend the `provider` union

#### Why this step
**Action:** implement the factory: `embed(text)` → `client.embed({texts:[text], model, inputType:'search_query'})`; `embedBatch(texts)` → `inputType:'search_document'`; expose `provider:'cohere'` + resolved `model`; wrap errors in `EmbedderError`; extend the `Embedder.provider` union to include `'cohere'` (`types.ts:38,70`).
**Reasoning:** blueprint Q2 + EC-4 (asymmetric input type — query vs doc must not be swapped) + ADR D1.

#### Files to edit
- `packages/core/src/domain/embedders/cohere-embedder.ts` (NEW), `cohere-embedder.test.ts` (NEW), `types.ts` (union), `index.ts` (export)

#### Deep file dependency analysis
Mirrors `openai-embedder.ts:45,179`. Imports `cohere-ai`. Implements the `Embedder` port.

#### TDD
- **RED (fake Cohere client):** `test_embed_query_uses_search_query_input_type`; `test_embedBatch_docs_use_search_document_input_type`; `test_exposes_provider_cohere_and_model`; `test_wraps_client_error_in_EmbedderError`.
- **GREEN:** implement + extend union.
- **REFACTOR:** share the request-build helper.

#### Concurrency tests
(none — single-threaded).

#### Acceptance criteria
- `assert` query path sends `inputType:'search_query'` and batch sends `'search_document'` (the EC-4 footgun).
- `embedder.provider` `equals` `'cohere'`; union compiles.

#### DoD
- `pnpm --filter @usetheo/rag test` green; typecheck clean.

## Phase 3 — Embedder-identity consistency guard

### T3.1 — Pure `embedder-identity` mismatch guard (D3)

#### Why this step
**Action:** a pure helper `assertEmbedderMatchesCollection(configured: {provider,model}, stored: {provider,model})` that throws a clear `EmbedderError` on mismatch; wire it at the **answer/retrieval handler** where the collection is loaded, reading the collection's stored identity via ONE query (`SELECT DISTINCT provider, model FROM embeddings WHERE collection...`).
**Reasoning:** EC-2 / ADR D3 — the #1 correctness hazard: querying a collection with a different embedder than it was ingested with returns silent garbage. Fail-fast, clear error.
**EC-1 (absorbed) — honest wiring contract:** `vector-retriever.ts` does NOT read embedder identity today, so the helper needs a real caller or it is dead code. Implementation MUST wire it to a real read at the handler boundary. If that read proves disproportionate to the slice, the guard is split into a dedicated follow-up milestone and M7 ships with the hazard DOCUMENTED (do not change the embedder env on a populated collection) — never a half-wired guard and never a dead `export`. The decision is made at implementation time and surfaced honestly (Rule 3).

#### Files to edit
- `packages/core/src/domain/embedders/embedder-identity.ts` (NEW), `embedder-identity.test.ts` (NEW); minimal wiring at the retrieval boundary (caller passes the collection's stored `(provider, model)`).

#### Deep file dependency analysis
Pure function over two identity tuples; consumed where retrieval already reads collection chunk metadata (`embeddings.provider`/`embeddings.model`).

#### TDD
- **RED:** `test_matching_identity_passes`; `test_mismatched_provider_throws_clear_error` (message names both identities, no secret); `test_mismatched_model_throws`.
- **GREEN:** implement + wire.
- **REFACTOR:** keep the helper pure; wiring is a one-line guard at the boundary.

#### Concurrency tests
(none — single-threaded) — pure function over two identity tuples.

#### Acceptance criteria
- Mismatch → `EmbedderError`; `assert` the thrown message `contains` both `provider` values and NOT a secret (`pnpm --filter @usetheo/rag test`).
- Match → no-op; `assert` `assertEmbedderMatchesCollection` `returns` without throwing on equal tuples.

#### DoD
- `pnpm --filter @usetheo/rag test` green.

## Phase 4 — Extend selection helpers (composition root)

### T4.1 — Extend `selectLlmProvider` + `selectEmbedder`

#### Why this step
**Action:** add an env-keyed branch to each: `THEORAG_LLM_PROVIDER=anthropic` + `ANTHROPIC_API_KEY` → `createAnthropicLlmProvider`; `THEORAG_EMBEDDER_PROVIDER=cohere` + `COHERE_API_KEY` → `createCohereEmbedder`. OpenAI remains the default when unset. Grader (M0) + query-rewriter (M1) inherit the LLM provider automatically (they consume `selectLlmProvider`).
**Reasoning:** blueprint Q5 + EC-1 (extend, not create) + ADR D1.

#### Files to edit
- `packages/api/src/server/providers/llm-provider-selection.ts`, `embedder-selection.ts`; `llm-provider-selection.test.ts`, `embedder-selection.test.ts`

#### Deep file dependency analysis
Extends the existing OpenAI-or-stub branch (`llm-provider-selection.ts`, `embedder-selection.ts`). `explicit` injection seam preserved (wins over env).

#### TDD
- **RED:** `test_selects_anthropic_when_provider_env_anthropic_and_key_present`; `test_falls_back_to_openai_when_provider_unset`; `test_explicit_wins_over_env`; same trio for embedder/cohere.
- **GREEN:** implement the branches.
- **REFACTOR:** keep the default-OpenAI path byte-identical (no behavior change for existing deployments).

#### Concurrency tests
(none — single-threaded) — env-driven selection at the composition root.

#### Acceptance criteria
- `assert` each env combination resolves the right concrete (`pnpm --filter @usetheo/rag-api test`); the OpenAI default path is byte-unchanged; `explicit` injection `wins` over env.

#### DoD
- `pnpm --filter @usetheo/rag-api test` green; typecheck clean.

## Phase 5 — Integration Validation

### T5.1 — M2 eval parity + env-gated live tests + gates

#### Why this step
**Action:** run the M2 eval harness (`packages/core/src/domain/eval/`) with the Anthropic `LlmProvider` injected and assert no faithfulness/recall regression vs OpenAI on the same golden set; add env-gated live integration tests for both adapters (`ANTHROPIC_API_KEY`/`COHERE_API_KEY` present → run, else skip); run `/deps-audit multi-provider` + `pnpm -r`.
**Reasoning:** blueprint Q6 + the cycle's Integration-Validation mandate. Parity is the milestone's proof that the abstraction holds.
**EC-2 (absorbed):** the eval-parity test is **inherently LIVE** (real Anthropic + OpenAI calls) — it MUST be env-gated (`ANTHROPIC_API_KEY` + `OPENAI_API_KEY` present → run, else `it.skip`), NOT a deterministic CI gate. CI determinism comes from the fake-client unit tests (T1.1/T2.1); parity is a gated/manual verification with recorded evidence in the implementation log.

#### Files to edit
- `packages/core/src/domain/eval/*provider-parity*.test.ts` (NEW); env-gated `*.integration.test.ts` for both adapters.

#### Deep file dependency analysis
Reuses `Evaluator` (injected `answer` fn + `Grader`, provider-agnostic). Live tests follow the existing `THEORAG_PG_URI`-gated pattern.

#### Failure-scenarios chaos pass
Covered by T1.1/T2.1 error-wrapping tests (client throws → typed domain error) + T3.1 mismatch guard; re-asserted at integration level.

#### Concurrency tests
(none — single-threaded).

#### Acceptance criteria
- Eval parity green (Anthropic injected, no regression beyond documented band).
- `/deps-audit multi-provider` ∈ {PASS, PASS_WITH_CAVEATS}; `pnpm -r test`/`typecheck`/`lint` `exit 0`; CHANGELOG updated.

#### DoD
- `python3 .claude/skills/implement/scripts/run_validation.py multi-provider` `exit 0`.

## Coverage Matrix

| Requirement (Goal / ROADMAP M7 DoD / blueprint) | Task(s) |
|---|---|
| Anthropic adapter behind `LlmProvider`; M0/M1/answer run on it | T1.1, T4.1 |
| Cohere embedder behind `Embedder`; provider-union extended | T2.1 |
| Provider-agnostic selection + env config; OpenAI default | T4.1 |
| Embedding-consistency guard (EC-2/D3) | T3.1 |
| M2 eval parity per LLM provider + provider-swap test | T5.1 |
| `/deps-audit` PASS on new SDKs; `pnpm -r` green; CHANGELOG | T5.1 |
| Anthropic max_tokens default + system extraction (EC-3) | T1.1 |
| Cohere asymmetric input type (EC-4) | T2.1 |

**Coverage: 8/8 requirements mapped (100%).**

## Failure scenarios

External I/O: the Anthropic + Cohere HTTP APIs (via their SDKs). Per `rules/testing.md` + blueprint:

| Dependency | Failure mode | Test reproduces | Expected |
|---|---|---|---|
| Anthropic API | client throws (4xx/5xx/network) | fake client rejects | `LlmProviderError` wrapping, context names model (T1.1) |
| Cohere API | client throws | fake client rejects | `EmbedderError` wrapping (T2.1) |
| Config | embedder ≠ collection identity | mismatched identities | clear `EmbedderError`, no silent retrieval (T3.1) |
| Anthropic API | abort mid-flight | aborted signal | AbortError propagates UNWRAPPED (T1.1, openai precedent) |

## Drawbacks & Risks

| Risk | Severity | Mitigation | Owner |
|---|---|---|---|
| Provider shape drift (usage fields, stop reasons, dims differ) | Medium | per-provider adapter behind the port + adapter tests + OpenAI baseline the eval is calibrated on | implementer |
| Silent retrieval garbage from embedder switch | High | T3.1 consistency guard (fail-fast, clear error) | implementer |
| Cohere asymmetric input type swapped (query↔doc) | Medium | T2.1 explicit per-method tests asserting the inputType | implementer |
| New runtime deps (CVE/maintenance) | Medium | `/deps-audit` + pinned `^` + thin adapters (blast radius one file) | implementer |

## Unresolved Questions

(none — every decision is resolved at plan time. The `embeddings.provider` column is confirmed free-text at `schema.ts:299` so extending the TS union to cohere needs no migration; the only implementation-time decision is T3.1's guard-wiring locus, handled honestly per EC-1.)

## Global Definition of Done

- All tasks' DoD met; Coverage Matrix 100%.
- `pnpm -r test`/`typecheck`/`lint` `exit 0`; M2 eval parity green with Anthropic injected.
- `/deps-audit multi-provider` ∈ {PASS, PASS_WITH_CAVEATS}.
- File-size budget: every new file ≤ 500 LoC (`architecture.md`); adapters split pure helpers (SRP).
- Quality gates: lint clean, no symbol fabrication, every new export has a caller or test.
- CHANGELOG `[Unreleased] § Added` updated.
- `run_validation.py multi-provider` `exit 0`; `/review` = READY_TO_MERGE.

## Final Phase: Integration Validation

Phase 5 (T5.1) IS the integration-validation phase: M2 eval parity proves the LLM abstraction holds end-to-end; env-gated live tests prove the real adapters work; `run_validation.py` consolidates test/typecheck/lint/coverage + code-quality + deps-audit. Not complete until `run_validation.py multi-provider` exits 0.
