# Blueprint: Multi-provider (Anthropic LLM + Cohere embedder) — M7

> Technical blueprint for M7 — add an Anthropic `LlmProvider` adapter and a Cohere `Embedder` adapter behind looprag's existing DIP ports, extend the existing selection helpers, and prove parity via the M2 eval harness. Answers all 6 research questions in `multi-provider-plan.md` with verified citations. Produced 2026-06-24.

## Context

ROADMAP.md § M7 targets removing single-vendor (OpenAI) lock-in — the #1 strategic gap. The DIP ports + selection helpers already exist; this blueprint resolves the exact API→contract mappings and the correctness guards so M7's `/to-plan` ships adapters without rework. Two references, both verified: `references/anthropic-sdk` (v0.105.0, MIT) for authoritative Anthropic types; `references/anythingllm` for mature multi-provider prior art (Cohere embed shape + provider dispatch).

## Objective

Enable M7's `/to-plan` to ship an Anthropic `LlmProvider` adapter + a Cohere `Embedder` adapter behind the existing DIP ports — with zero rework — by resolving: (1) the exact Anthropic-Messages → `LlmProvider.generate` mapping, (2) the Cohere-embed → `Embedder` mapping incl. asymmetric input type + the `provider`-union extension, (3) the collection embedding-consistency guard, (4) the extension shape for the existing `selectLlmProvider`/`selectEmbedder` helpers, (5) the dependency/CVE surface, and (6) the parity-test strategy (M2 eval per provider + env-gated integration tests). Success = `/discover-confidence` ≥ SHIPPABLE_WITH_CAVEATS and every adapter decision is citation-backed.

## Coverage Corner 1 — Integration Tests

**Q6 — provider parity proof + env-gated integration.**

Parity is proven by **injecting** the new provider into the existing M2 eval harness (`packages/core/src/domain/eval/evaluator.ts` — the `Evaluator` takes an injected `answer` fn + `Grader`; both are provider-agnostic). The plan runs the eval suite twice — once with the OpenAI `LlmProvider`, once with the Anthropic one — and asserts faithfulness/recall@k do not regress beyond a documented band on the same golden set.

Live integration tests (real Anthropic/Cohere calls) are **env-gated** like the existing real-pgvector tests (gated by `LOOPKNOWLEDGE_PG_URI`): a new adapter integration test runs only when `ANTHROPIC_API_KEY` / `COHERE_API_KEY` are present, else `it.skip`. Unit tests use a fake SDK client (the OpenAI adapter precedent: a stub client injected into the factory), so CI is deterministic and key-free.

## Coverage Corner 2 — Dependencies

**Q4 — SDK versions / licenses / CVE surface.**

| Dep | Version | License | Notes |
|---|---|---|---|
| `@anthropic-ai/sdk` | `^0.105.0` | MIT | Official Anthropic SDK; `references/anthropic-sdk/package.json` |
| `cohere-ai` | `^8.0.0` | MIT | Official Cohere SDK (`cohere-ai/cohere-typescript` license = MIT via gh) |

Both MIT, both first-party. Authoritative CVE check is `/deps-audit multi-provider` at the plan phase (isolated install + `osv-scanner` + `npm audit`, as done for M6). Seed: 2 new direct deps; OpenAI stays the baseline (already present). Voyage (`voyageai@0.4.0`, MIT) is the documented alternative embedder — out of V1 scope (ADR D2).

## Coverage Corner 3 — Tools

**Q5 — EXTEND the existing selection helpers (EC-1 — they already exist).**

`packages/api/src/server/providers/` already has `llm-provider-selection.ts`, `embedder-selection.ts`, `grader-selection.ts`, `query-rewriter-selection.ts`. Today `selectLlmProvider` is OpenAI-or-stub keyed on `OPENAI_API_KEY`; `selectEmbedder` is OpenAI-or-stub keyed on `OPENAI_API_KEY`. M7 **extends** each with a provider branch keyed on an explicit env selector, preserving OpenAI as the default:

```ts
// selectLlmProvider — extended shape (illustrative)
const provider = (env['LOOPKNOWLEDGE_LLM_PROVIDER'] ?? '').toLowerCase();   // '' | 'openai' | 'anthropic'
if (opts.explicit) return opts.explicit;
if (provider === 'anthropic' && (env['ANTHROPIC_API_KEY'] ?? '').length > 0)
  return createAnthropicLlmProvider({ apiKey: env['ANTHROPIC_API_KEY']! });
// default preserved:
return (env['OPENAI_API_KEY'] ?? '').length > 0
  ? createOpenAILlmProvider({ apiKey: env['OPENAI_API_KEY']! })
  : createStubLlmProvider();
```

`selectEmbedder` extends identically with `LOOPKNOWLEDGE_EMBEDDER_PROVIDER` → `createCohereEmbedder`. The grader (M0) + query-rewriter (M1) selection helpers consume an `LlmProvider`, so they inherit the new provider automatically once `selectLlmProvider` is extended — no separate change. Env keys: `LOOPKNOWLEDGE_LLM_PROVIDER`, `ANTHROPIC_API_KEY`, `LOOPKNOWLEDGE_EMBEDDER_PROVIDER`, `COHERE_API_KEY`.

## Coverage Corner 4 — Techniques

**Q1 — Anthropic Messages API → `LlmProvider.generate` mapping** (all citations `references/anthropic-sdk/src/resources/messages/messages.ts`):

| Our `LlmProvider` field | Anthropic field | Rule |
|---|---|---|
| `Message[]` (role system) | `system?: string \| TextBlockParam[]` (:3040) | **Extract** `role:'system'` messages into the top-level `system` param; concatenate if multiple (NOT a message role) |
| `Message[]` (user/assistant) | `messages: MessageParam[]` (:2967) | Pass through as `{role, content}` |
| `GenerateOptions.maxTokens` | `max_tokens: number` (:2898) **REQUIRED** | **Supply a default (4096)** when omitted — Anthropic requires it (OpenAI does not) |
| `GenerateOptions.model` | `model: Model` (:2975) | Default e.g. `claude-3-5-haiku-latest` |
| `LlmResponse.text` | `Message.content: ContentBlock[]` (:1006), `TextBlock.text` (:1560) | Join the `text` of all `TextBlock`s in `content` |
| `LlmResponse.finishReason` | `stop_reason: StopReason\|null` (:1093), `StopReason` (:1558) | Map: `end_turn`/`stop_sequence`→`stop`; `max_tokens`→`length`; `tool_use`→`tool_calls`; `refusal`→`content_filter`; `pause_turn`→`stop` |
| `LlmResponse.usage` | `Usage` (:2313): `input_tokens` (:25), `output_tokens` (:30) | `promptTokens=input_tokens`, `completionTokens=output_tokens`, `totalTokens=sum` (EC-5 partial-usage coercion precedent from openai adapter) |
| `LlmResponse.raw` | full `Message` | escape hatch |
| `generateStream?` | `messages.stream()` (anthropic SDK) | Optional; map `content_block_delta` text deltas → `LlmDelta` (parity with openai adapter's streaming) |

**Q2 — Cohere embed → `Embedder` mapping** (citations `references/anythingllm/server/utils/EmbeddingEngines/cohere/index.js`):

| Our `Embedder` field | Cohere | Rule |
|---|---|---|
| `provider` | n/a | Extend the union `'stub'\|'openai'` → add `'cohere'` (`embedders/types.ts`); the schema `(chunk_id, provider, model)` index already accepts any value |
| `model` | `embed-english-v3.0` / `embed-multilingual-v3.0` (:14) | Resolved model string persisted to `embeddings.model` |
| `embed(text)` (query) | `.embed({texts, model, inputType:'search_query'})` (:23) | **EC-4: query uses `search_query`** |
| `embedBatch(texts)` (docs) | `.embed({texts, model, inputType:'search_document'})` (:30,37) | **EC-4: docs use `search_document`** (asymmetric — getting this backwards silently degrades retrieval) |
| dimensions | 1024 (v3) | Fixed per model; persisted alongside provider/model |

**Q3 — Embedding-consistency guard (EC-2 — the #1 correctness hazard).**

Vectors from different embedding models/dimensions are NOT comparable. A collection embedded with OpenAI then queried with Cohere returns silent garbage. The schema already records embedder identity via the unique `(chunk_id, provider, model)` index. **Guard:** a collection is bound to the `(provider, model, dimensions)` it was first ingested with; query-time embedding MUST use the same identity. M7 surfaces a clear error (not silent wrong results) when the configured embedder differs from a collection's stored embedder identity. Prior art: anythingllm pins an embedder per workspace. This is a MUST in the plan's DoD.

## Cross-cutting Comparison

| Dimension | OpenAI (baseline) | Anthropic (new LLM) | Cohere (new embedder) |
|---|---|---|---|
| System prompt | a `system` message role | top-level `system` param (extract) | n/a |
| max_tokens | optional | **required** (default 4096) | n/a |
| Response shape | `choices[].message.content` | `content[]` TextBlocks (join) | `embeddings[]` |
| Usage fields | `prompt_tokens`/`completion_tokens` | `input_tokens`/`output_tokens` | n/a |
| finish/stop | `finish_reason` | `stop_reason` (map enum) | n/a |
| Asymmetric input | no | n/a | **yes** (`search_query` vs `search_document`) |
| Selection | `selectLlmProvider`/`selectEmbedder` (OpenAI default) | extend same helper | extend same helper |

## ADRs

### D1 — Adapters mirror the OpenAI adapter shape; extend (not replace) selection helpers

**Decision:** `createAnthropicLlmProvider` / `createCohereEmbedder` mirror `createOpenAILlmProvider` / `createOpenAIEmbedder` (factory + injected SDK client test seam + domain-error wrapping); the existing `selectLlmProvider`/`selectEmbedder` get a provider branch keyed on `LOOPKNOWLEDGE_LLM_PROVIDER`/`LOOPKNOWLEDGE_EMBEDDER_PROVIDER`, OpenAI default preserved.

**Rationale:** DIP (`architecture.md §2`); EC-1 (helpers already exist — extending avoids rework/duplication); consistency with the proven OpenAI adapters.

**Alternatives considered:** new selection layer (rejected — EC-1 duplication); a universal-proxy provider abstraction (rejected — the ports already exist; `embedders/types.ts` D2 explicitly REJECTED universal-proxy in favor of native impls).

### D2 — One new embedder (Cohere); Voyage documented as the alternative

**Decision:** V1 adds Cohere only.

**Rationale:** prior art in anythingllm + rerank synergy + mature SDK; adding two embedders doubles surface for no proven need (YAGNI). The port makes Voyage trivial later.

**Alternatives considered:** Voyage (RAG-specialized) — deferred; both — rejected (YAGNI).

### D3 — Collection is bound to one embedder identity (consistency guard)

**Decision:** query-time embedding MUST match the `(provider, model, dimensions)` a collection was ingested with; a mismatch raises a clear domain error, never silent wrong retrieval.

**Rationale:** EC-2 — cross-model vectors are incomparable; the `(chunk_id, provider, model)` unique index already records identity. Correctness > convenience (M0/M2 thesis).

**Alternatives considered:** allow free switching (rejected — silent garbage); auto-re-embed on switch (deferred — expensive, a future migration feature).

## Recommendations

1. **Anthropic adapter** (`packages/core/src/domain/llm-providers/anthropic-llm-provider.ts`) — factory mirroring the OpenAI one; system-extraction + `max_tokens` default 4096 + `stop_reason`→`finishReason` map + `input/output_tokens`→usage; injected SDK client test seam; `LlmProviderError` wrapping. Optional `generateStream` parity.
2. **Cohere adapter** (`packages/core/src/domain/embedders/cohere-embedder.ts`) — factory; `embed`→`search_query`, `embedBatch`→`search_document`; `provider:'cohere'`; extend the `Embedder.provider` union; `EmbedderError` wrapping.
3. **Extend** `selectLlmProvider` + `selectEmbedder` with the env-keyed provider branch; OpenAI default preserved; unit tests for each branch.
4. **Consistency guard** (D3) — bind collection ↔ embedder identity; clear error on mismatch; test it.
5. **Parity proof** — run the M2 eval harness with the Anthropic provider injected (no faithfulness regression on the golden set); env-gated live integration tests for both adapters; deterministic unit tests with fake SDK clients.
6. `/deps-audit multi-provider` PASS on `@anthropic-ai/sdk` + `cohere-ai`; `pnpm -r` green; CHANGELOG.

### Blocked questions

None — all 6 answered with verified citations.
