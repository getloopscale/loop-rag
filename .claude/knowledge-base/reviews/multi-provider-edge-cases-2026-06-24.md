# Discover Edge Case Review — multi-provider

Date: 2026-06-24
Discovery plan analyzed: .claude/knowledge-base/discoveries/plans/multi-provider-plan.md
Research questions analyzed: 6
Edge cases found: 4 (MUST FIX: 1, SHOULD TEST: 0, DOCUMENT: 3)

Citation pre-validation (all verified):
- Anthropic types at v0.105.0: `Message` (messages.ts:1006), `stop_reason: StopReason|null` (:1093), `StopReason = end_turn|max_tokens|stop_sequence|tool_use|pause_turn|refusal` (:1558), `TextBlock` (:1560), `Usage` (:2313, `input_tokens`/`output_tokens`), `MessageCreateParamsBase` (:2884), `max_tokens: number` REQUIRED (:2898), `system?: string|TextBlockParam[]` (:3040) ✅
- Cohere embed shape (asymmetric `search_query`/`search_document`, `embed({texts,model,inputType})`): `anythingllm/server/utils/EmbeddingEngines/cohere/index.js:14,23,30,37` ✅
- Selection helpers EXIST: `packages/api/src/server/providers/{llm-provider,embedder,grader,query-rewriter}-selection.ts` ✅
- `selectLlmProvider` is OpenAI-or-stub today (`llm-provider-selection.ts`) ✅

## MUST FIX

### EC-1: Q5 framing wrong — selection helpers ALREADY exist; the plan must EXTEND, not create
- **Affected question:** Q5
- **Family:** Method / Reference path
- **Scenario:** Q5 asks "what provider-selection pattern should the composition root use" as if it must be built. But `packages/api/src/server/providers/` already has `llm-provider-selection.ts`, `embedder-selection.ts`, `grader-selection.ts`, `query-rewriter-selection.ts`. `selectLlmProvider` today does OpenAI-or-stub keyed on `OPENAI_API_KEY`.
- **Impact:** /discover-execute would propose a NEW selection layer (rework + duplication) instead of EXTENDING the existing one with a provider branch keyed on a new env var (e.g. `LOOPKNOWLEDGE_LLM_PROVIDER`).
- **Suggested fix:** Re-scope Q5 to "how to EXTEND `selectLlmProvider`/`selectEmbedder` to recognize the new provider (env-keyed branch, OpenAI default preserved)" — Read the existing helpers as the integration point.

## DOCUMENT

### EC-2: Embedding-provider switch on an existing collection silently corrupts retrieval
- **Affected question:** Q3
- **Accepted risk → elevate to a guard requirement:** vectors from different embedding models/dimensions are NOT comparable. If a collection's documents were embedded with OpenAI and a query is later embedded with Cohere (or a different model/dimension), retrieval returns silent garbage (no error, wrong results). The schema already records embedder identity via the unique `(chunk_id, provider, model)` index. The blueprint MUST propose binding embedder identity to the collection and using the SAME embedder for query-time as was used at ingest — the #1 correctness hazard of M7.

### EC-3: Anthropic `max_tokens` is REQUIRED + `system` is a top-level param
- **Affected question:** Q1
- **Accepted risk:** unlike OpenAI (optional `max_completion_tokens`), Anthropic requires `max_tokens` (messages.ts:2898) — the adapter MUST supply a default (e.g. 4096) when `GenerateOptions.maxTokens` is omitted. And `system` is NOT a message role — the adapter MUST extract `role:'system'` messages from our `Message[]` into the top-level `system` param (messages.ts:3040); multiple system messages → concatenate. The blueprint must state both rules.

### EC-4: Cohere asymmetric input type — query vs document
- **Affected question:** Q2
- **Accepted risk:** Cohere embeddings are asymmetric — `Embedder.embed` (single, used at query time) MUST pass `inputType: search_query`; `Embedder.embedBatch` (documents at ingest) MUST pass `inputType: search_document` (anythingllm cohere:14,23,30). Getting this backwards degrades retrieval silently. The blueprint must encode the per-method input type.

## Summary

| Question | Edges | MUST FIX | DOCUMENT |
|----------|-------|----------|----------|
| Q1 | 1 | 0 | 1 (EC-3) |
| Q2 | 1 | 0 | 1 (EC-4) |
| Q3 | 1 | 0 | 1 (EC-2) |
| Q5 | 1 | 1 (EC-1) | 0 |

**Verdict:** DISCOVERY PLAN OK — the single MUST FIX (EC-1) is a Q5 re-scope to "extend the existing selection helpers", not a structural rewrite. EC-2/EC-3/EC-4 are correctness rules the blueprint must encode.
