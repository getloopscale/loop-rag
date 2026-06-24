# Edge Case Review — multi-provider (implementation plan)

Date: 2026-06-24
Plan: knowledge-base/plans/multi-provider-plan.md
Tasks analyzed: 5 (T1.1, T2.1, T3.1, T4.1, T5.1)
Edge cases found: 4 (MUST FIX: 1, SHOULD TEST: 1, DOCUMENT: 2)

Pre-validation:
- `embeddings.provider` is `text('provider').notNull()` (`schema.ts:299`) — **free-text, no DB enum** → extending the TS union to `'cohere'` needs **NO migration** (resolves the plan's Unresolved Question). ✅
- Unique index `embeddings_chunk_provider_model` on `(chunk_id, provider, model)` (`schema.ts:306`) accepts any provider string. ✅

## MUST FIX

### EC-1: T3.1 guard wiring locus is unconfirmed — the retriever does not read collection embedder identity today
- **Affected task:** T3.1
- **Family:** State / Integration
- **Scenario:** the plan wires `assertEmbedderMatchesCollection` "at the retrieval/answer boundary", but `vector-retriever.ts` does NOT currently read the collection's stored `(provider, model)`. Wiring the guard requires a NEW read of a collection's embedder identity, whose exact locus is unverified. Shipping the pure helper WITHOUT a real caller = dead code (a code-quality `dead_public_export` FAIL).
- **Impact:** risk of either dead code (helper with no caller) OR an invasive, unscoped change to the retrieval path.
- **Suggested fix:** Make T3.1 explicit: implement the pure helper AND wire it at the **answer/retrieval handler** where the collection is already loaded, reading the collection's stored identity via ONE query (`SELECT DISTINCT provider, model FROM embeddings WHERE collection...`). If implementation reveals the read is disproportionate (> the slice), the guard becomes a dedicated follow-up milestone and M7 ships with the hazard DOCUMENTED (do not change the embedder env on a populated collection) — an honest constraint, never a half-wired guard or dead code. Decide at implementation time, surface honestly.

## SHOULD TEST

### EC-2: M2 eval-parity (T5.1) is inherently a LIVE test — needs real Anthropic + OpenAI
- **Affected task:** T5.1
- **Suggested test:** `test_eval_parity_anthropic_vs_openai` MUST be **env-gated** (`ANTHROPIC_API_KEY` + `OPENAI_API_KEY` present → run, else `it.skip`) — it cannot be a deterministic CI gate because "no faithfulness regression" requires real LLM calls. CI keeps determinism via the fake-client unit tests (T1.1/T2.1); parity is a gated/manual verification with recorded evidence.

## DOCUMENT

### EC-3: Anthropic `pause_turn`/`refusal` stop reasons have no exact OpenAI equivalent
- **Affected task:** T1.1
- **Accepted risk:** `StopReason` includes `pause_turn` + `refusal` with no 1-to-1 OpenAI `finishReason`. Mapping: `refusal`→`content_filter` (closest), `pause_turn`→`stop`. Documented in the adapter; downstream only branches on `stop`/`length`, so the approximation is safe.

### EC-4: Cohere embed batch size + token limits
- **Affected task:** T2.1
- **Accepted risk:** Cohere caps texts-per-call + token-per-text (anythingllm chunks at ~1945 chars, cohere:19). The adapter should pass batches straight through (the chunker already bounds chunk size upstream); if Cohere rejects an oversized batch, the `EmbedderError` wrapping surfaces it. No client-side re-chunking in V1 (YAGNI) — documented.

## Summary

| Task | Edges | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------|----------|-------------|----------|
| T1.1 | 1 | 0 | 0 | 1 (EC-3) |
| T2.1 | 1 | 0 | 0 | 1 (EC-4) |
| T3.1 | 1 | 1 (EC-1) | 0 | 0 |
| T5.1 | 1 | 0 | 1 (EC-2) | 0 |

**Verdict:** PLAN NEEDS ADJUSTMENT — absorb EC-1 (make T3.1's wiring explicit + the honest fallback) and EC-2 (eval-parity is env-gated, not a CI gate) into the plan. EC-3/EC-4 are adapter-doc notes.
