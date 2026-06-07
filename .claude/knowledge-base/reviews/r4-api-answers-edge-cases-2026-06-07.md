# Edge Case Review — r4-api-answers

Date: 2026-06-07
Tasks analyzed: 7 (T0.1, T1.1, T2.1, T3.1, T4.1, T5.1, T6.1)
Edge cases found: 6 (MUST FIX: 1, SHOULD TEST: 3, DOCUMENT: 2)

## MUST FIX

### EC-1: T5.1 stub-LLM marker-injection relies on prompt format that isn't pinned by the lib's `buildMessages` contract

- **Affected task:** T5.1
- **Family:** Boundary / Format
- **Scenario:** The test's `makeMarkerEchoStubLlm()` regex parses `[a-z0-9_]{7,8}` markers out of the LAST user message in `messages`. This depends on `buildMessages(question, chunks)` in `packages/rag/src/pipeline/answer.ts` actually embedding those markers in the LAST message AND not, say, in a system message OR with a different format (e.g., `<chunk id="...">`). If lib's prompt construction evolves, the test silently goes from GREEN to flaky (stub never finds a marker → never injects citation → Goal SMART assertion fails).
- **Impact:** Goal SMART contract becomes lib-prompt-format-dependent without explicit pinning. The Goal assertion `citations[0].chunk_id === retrieved_chunks[0].id` is the test's whole reason for existing — if it goes flaky, the slice cannot prove the Goal at integration level.
- **Suggested fix:** T5.1 must add a pre-assertion that BEFORE invoking the handler, the test logs `lib's prompt format used` (e.g., by stubbing the LlmProvider to capture `messages` and assert on shape) — OR pin the lib's `buildMessages` output format via a snapshot test in the lib that both T5.1 stub helper and lib stay aligned with. Add as a sub-step in T5.1: "verify stub's regex matches lib's emitted marker format by calling `buildMessages` directly first".

## SHOULD TEST

### EC-2: T3.1 handler may need to construct `createAnswerPipeline` per-request OR per-app — race-condition with mutable lib state?

- **Affected task:** T3.1, T4.1
- **Family:** Concurrency / Resource lifecycle
- **Suggested test:** Add a contract test that POSTs 5 concurrent answers via `Promise.all(5)` against the SAME stub-LLM/stub-pipeline app — assert all 5 return 200 with consistent shape (no shared-state pollution). T5.1's EC-7-style concurrency test partially covers this but at integration level, not contract level. Belt-and-suspenders.

### EC-3: T2.1 contract test #11 ("citations top-1 chunk_id match") uses stub retriever that always returns the SAME ordered chunks — what if real lib's `queryImpl` re-orders by HNSW?

- **Affected task:** T2.1 test #11
- **Family:** Test-vs-prod parity
- **Suggested test:** The contract test injects its own stub Retriever (not real `queryImpl`) so the ordering is whatever the test stub returns. That's fine for testing the citation MATCH behavior. But the GOAL SMART metric (T5.1) uses the real lib's `queryImpl` ordering. Add a halt-loop checkpoint: "T5.1 must NOT inject a custom retriever — let createAnswerPipeline construct its own from {pool, embedder}, so the test exercises the same `queryImpl` ordering production will use".

### EC-4: T4.1 wiring assumes `createAnswerPipeline` accepts all stages even when only `answer` is invoked — verify in T0.1

- **Affected task:** T4.1, T0.1
- **Family:** Dependency / API contract
- **Suggested test:** T0.1's inventory MUST verify `createAnswerPipeline({pool, loader, chunker, embedder, retriever, llmProvider})` either (a) accepts undefined/null for unused stages OR (b) requires all stages — and if (b), document the lightweight loader/chunker construction cost (createTxtLoader + createRecursiveCharacterChunker + createTiktokenTokenizer is ~50ms at app boot — acceptable, not free). Add as inventory question #6.

## DOCUMENT

### EC-5: T3.1 handler error-classification order matters when nested errors occur (PipelineError wrapping LlmProviderError)

- **Accepted risk:** If lib's `answerImpl` wraps LlmProviderError in a PipelineError before re-throwing (it currently does NOT per `answer.ts` catch block lines 67-71: `if (e instanceof Error && (e.name === 'PipelineError' || e.name === 'LlmProviderError')) throw e`), the handler's catch order matters. If lib changes to wrap, our `LlmProviderError → 503` branch never fires; PipelineError → 422 catches everything. ACCEPTED because lib's current behavior is "pass-through both error types" — verified in T0.1 inventory. Document the dependency on lib's catch behavior in T3.1's deep dependency analysis. If lib changes, this slice's error classification REGRESSES silently.

### EC-6: T6.1 dogfood s004 placeholder is documentation-only — no CI gate from it

- **Accepted risk:** s004 placeholder ships a `expected.md` documenting the future scenario but NO `scenario.ts`. This means `pnpm --filter @usetheo/rag-api dogfood-run` will not execute s004 — the dogfood gate for this slice exists at INTEGRATION-TEST level only (T5.1's Goal SMART). Acceptable per evolutive scenario catalog convention (rc.11 + rc.12 + rc.13 all followed this — s003 placeholder for retrievals shipped same way and is still pending follow-up). No regression introduced.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T0.1 | 1 | 0 | 1 (EC-4) | 0 |
| T1.1 | 0 | 0 | 0 | 0 |
| T2.1 | 1 | 0 | 1 (EC-3) | 0 |
| T3.1 | 2 | 0 | 1 (EC-2) | 1 (EC-5) |
| T4.1 | 1 | 0 | 1 (EC-2 shared) | 0 |
| T5.1 | 2 | 1 (EC-1) | 0 | 0 |
| T6.1 | 1 | 0 | 0 | 1 (EC-6) |
| **Total** | **6** | **1** | **3** | **2** |

**Verdict:** PLAN NEEDS ADJUSTMENT (1 MUST FIX — EC-1)

## Recommended action

1. Plan author absorbs EC-1 into T5.1's Deep Dependency Analysis: add explicit verification step that the stub's marker regex matches lib's `buildMessages` emitted format. Bump plan to v1.1.
2. Halt-loop checkpoints for EC-2/3/4 fold into `/implement` per-task self-checks.
3. EC-5/6 become inline notes in the affected tasks when the implementation runs.
