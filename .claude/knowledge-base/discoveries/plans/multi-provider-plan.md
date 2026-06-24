# Discovery Plan: Multi-provider (Anthropic LLM + Cohere embedder) — M7

> **Version 1.1** (2026-06-24 — absorbed `/discover-edge-cases` MUST-FIX EC-1: selection helpers ALREADY exist (`packages/api/src/server/providers/*-selection.ts`); Q5 re-scoped to EXTEND `selectLlmProvider`/`selectEmbedder`, not create. EC-2/3/4 (embedding-consistency guard, Anthropic max_tokens+system, Cohere asymmetric input type) recorded as correctness rules for the blueprint.)
>
> **Version 1.0** — Investigate how to add a 2nd LLM provider (Anthropic, official `@anthropic-ai/sdk`) and a 2nd embedder provider (Cohere, official `cohere-ai`) behind looprag's existing `LlmProvider` / `Embedder` DIP ports, mirroring the OpenAI adapters, with a provider-agnostic selection helper at the composition root. Output blueprint enables M7's `/to-plan` to decide the exact API→contract mappings, the contract/schema extensions, the provider-consistency guard, the selection pattern, and the parity-test strategy.

**Slug:** `multi-provider`
**Owner:** paulohenriquevn
**Created:** 2026-06-24
**Time budget:** 3h (anthropic-sdk: 1.5h, cohere via anythingllm + docs: 1h, anythingllm selection prior art: 0.5h)

## Context

ROADMAP.md § M7 makes removing single-vendor (OpenAI) lock-in the #1 strategic gap. The DIP ports already exist — `LlmProvider` (`packages/core/src/domain/llm-providers/types.ts:69`) and `Embedder` (`packages/core/src/domain/embedders/types.ts`) — and the OpenAI adapters (`openai-llm-provider.ts`, `openai-embedder.ts`) are the shape to mirror. Two real complications make discovery worthwhile: (a) the Anthropic Messages API diverges structurally from OpenAI chat completions (system is a top-level param, `max_tokens` is required, the response is content-blocks, usage uses `input_tokens`/`output_tokens`, `stop_reason` has a different enum); (b) `Embedder.provider` is a **literal union** `'stub' | 'openai'` tied to a unique DB index `(chunk_id, provider, model)`, and Cohere embeddings are **asymmetric** (`search_query` vs `search_document`) — plus mixing embedding providers/models within one collection breaks vector comparability. Boundaries: `.claude/rules/architecture.md` (DIP at composition root — adapters injected, not owned) + `.claude/rules/testing.md` (provider parity proven via the M2 eval harness).

## Objective

Let M7's `/to-plan` decide, with citations: the exact Anthropic-Messages → `LlmProvider` mapping; the Cohere-embed → `Embedder` mapping (incl. asymmetric input type + provider-union extension); the collection embedding-consistency guard; the provider-selection/config pattern (mirroring `reranker-selection`/`analytics-selection`); the dependency/CVE surface; and the parity-test strategy.

- [ ] All research questions answered with citations to `.claude/knowledge-base/references/`
- [ ] Cross-cutting comparison table (OpenAI vs Anthropic LLM shapes; OpenAI vs Cohere embed shapes)
- [ ] ≥ 1 concrete decision proposal per question
- [ ] `/discover-confidence` verdict ≥ SHIPPABLE_WITH_CAVEATS

## In-Scope / Out-of-Scope

### In-Scope (per reference project)

| Project | In-scope subdirectories | Reason |
|---|---|---|
| `.claude/knowledge-base/references/anthropic-sdk/` (tag/pkg v0.105.0) | `src/resources/messages/messages.ts`, `src/client.ts`, `package.json` | Authoritative Anthropic Messages API types the LLM adapter maps |
| `.claude/knowledge-base/references/anythingllm/` | `server/utils/AiProviders/anthropic/`, `server/utils/AiProviders/cohere/`, `server/utils/EmbeddingEngines/cohere/` | Mature multi-provider prior art (real call shapes + selection) |

### Out-of-Scope (explicit)

| Project / Subdir | Why excluded |
|---|---|
| `anthropic-sdk/src/resources/beta/` | Beta APIs; we use the stable Messages API |
| anythingllm's caching / model-map machinery (`#buildSystemPrompt`, MODEL_MAP) | Provider-specific extras beyond our minimal `generate`/`embed` contract (YAGNI) |
| Voyage embedder | Documented as the alternative in the blueprint, but V1 picks ONE new embedder (Cohere) to keep scope tight; Voyage is a future follow-up |
| Any project NOT cloned into `references/` | Cross-Project Rule |

## ADRs

### D1 — Time budget + stop conditions

**Decision:** anthropic-sdk 1.5h; cohere (via anythingllm + npm docs) 1h; anythingllm selection 0.5h.

**Rationale:** the Anthropic LLM mapping is the structurally hardest (divergent API) → deepest dive; Cohere embed is well-shown in anythingllm; selection mirrors an existing in-repo pattern.

**Stop condition — per question:** Fase A empty after 3 variant retries → mark BLOCKED, continue. **Per project:** budget exhausted → remaining questions BLOCKED. Never fabricate (Rule 3).

### D2 — One new embedder (Cohere), not two

**Decision:** V1 adds Cohere only; Voyage documented as the alternative.

**Rationale:** Cohere has both prior art in anythingllm (LLM + embedding) and rerank synergy; adding two embedders at once doubles surface for no proven need (YAGNI). The port makes adding Voyage later trivial.

**Alternatives considered:** Voyage (RAG-specialized, MIT) — deferred; both at once — rejected (YAGNI).

## Research Questions

| # | Question | Corner | Reference project(s) | Fase A (broad map) | Fase B (deep Read) | Expected answer shape |
|---|---|---|---|---|---|---|
| Q1 | How does the Anthropic Messages API map to our `LlmProvider.generate` contract — system extraction, required `max_tokens`, content-block response, `stop_reason`→`finishReason`, `usage{input,output}`→`{promptTokens,completionTokens,totalTokens}`, streaming? | techniques | `anthropic-sdk` | `grep -nE "MessageCreateParams\|stop_reason\|Usage\|TextBlock\|content:" src/resources/messages/messages.ts` | Read the `MessageCreateParams` + `Message` + `Usage` + `StopReason` types end-to-end | A mapping table (our field ← Anthropic field) + the system-extraction + max_tokens-default rules, with `path:line` |
| Q2 | How does the Cohere embed API map to our `Embedder` contract — model (`embed-english-v3.0`/`embed-v3`), **asymmetric `search_query` vs `search_document`**, batch, dimensions, and the `provider` union extension to `'cohere'`? | techniques | `anythingllm` | Read `EmbeddingEngines/cohere/index.js` for the real `.embed({texts, model, inputType})` shape | Capture asymmetric input type (query vs doc) + batch chunking + model default | Mapping + the `embed` (query→search_query) vs `embedBatch` (docs→search_document) rule + provider-union change, with citations |
| Q3 | What breaks if a collection's documents and queries are embedded with DIFFERENT providers/models, and how do we guard it (the embedding-consistency constraint)? | techniques | `anythingllm`, in-repo schema | Read how anythingllm pins an embedder per workspace; cross-ref our `(chunk_id, provider, model)` unique index | Determine the guard: a collection is bound to one (provider, model, dimensions); query MUST use the same | A guard proposal (bind embedder identity to the collection; reject/var on mismatch) + citations |
| Q4 | What are the SDK versions, licenses, and CVE/dependency surface for `@anthropic-ai/sdk` and `cohere-ai`? | deps | `anthropic-sdk` | Read `anthropic-sdk/package.json` deps; `npm view`/`osv-scanner` for both | Confirm MIT + transitive CVE count (authoritative check happens in `/deps-audit` at plan phase) | Versions + licenses + a deps-audit seed list |
| Q5 | How to **EXTEND** the EXISTING `selectLlmProvider` / `selectEmbedder` helpers (`packages/api/src/server/providers/*-selection.ts`) to recognize the new provider via an env-keyed branch, preserving the OpenAI default? (EC-1: they already exist — extend, do NOT create) | tools | in-repo, `anythingllm` | Read `providers/llm-provider-selection.ts` + `providers/embedder-selection.ts` (the integration points) | Capture the current OpenAI-or-stub branch + where the Anthropic/Cohere branch slots in (env key, e.g. `LOOPKNOWLEDGE_LLM_PROVIDER`) | The exact diff-shape to extend each selection helper + the env keys, with citations |
| Q6 | How is provider parity proven — can the M2 eval harness (`packages/core/src/domain/eval/`) run per LLM provider, and how are integration tests gated by env API keys? | tests | in-repo, `anythingllm` | Read our `eval/evaluator.ts` + an existing integration-test gating pattern (`describeIntegration`/env-gated) | Determine: run the eval suite with the Anthropic provider injected; gate live tests behind `ANTHROPIC_API_KEY`/`COHERE_API_KEY` | A parity-test plan: eval-per-provider + env-gated integration tests, with citations |

## Coverage Matrix

| Corner | Questions mapped | Status |
|---|---|---|
| Integration tests | Q6 | Covered |
| Dependencies | Q4 | Covered |
| Tools | Q5 | Covered |
| Techniques | Q1, Q2, Q3 | Covered |

**Coverage: 4/4 corners covered (100%)** — each corner 1–3 questions (budget: 6 total, max 3/corner).

## Halt-loop Checkpoints

| Checkpoint | Assertion | Action if fails |
|---|---|---|
| Before answering Qx | declared reference path exists | Mark Qx BLOCKED "path not found", continue |
| Per-question Fase A | ≥ 1 hotspot OR 3 retries | Mark Qx BLOCKED "Fase A exhausted", continue |
| After answering Qx | section has ≥ 1 citation | Re-iterate Qx (1 retry max) |
| Before promising complete | all 4 corners populated | Refuse promise, continue |

## Acceptance Criteria

- [ ] All 6 questions answered OR explicitly BLOCKED with reason
- [ ] Every citation resolves to a real path in `references/`
- [ ] Blueprint has: Anthropic + Cohere mapping tables, the consistency guard, the selection-helper shape, the deps seed, the parity-test plan
- [ ] ≥ 1 ADR (expected: embedder-consistency guard; one-new-embedder scope; selection-helper default)
- [ ] `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS

## Global Definition of Done

Per `.claude/rules/discover-blueprint-golden-rule.md`: 4 coverage corners populated, zero fabricated citations, ≥ 1 ADR.
