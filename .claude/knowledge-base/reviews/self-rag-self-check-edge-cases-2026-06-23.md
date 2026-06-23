# Edge Case Review — self-rag-self-check (M0)

Date: 2026-06-23
Tasks analyzed: 5 (T1.1, T2.1, T2.2, T3.1, T3.2)
Edge cases found: 5 (MUST FIX: 2, SHOULD TEST: 1, DOCUMENT: 2)

## MUST FIX

### EC-1: regen with identical messages is near-useless (no corrective signal)
- **Affected task:** T2.1
- **Family:** State
- **Scenario:** When the first generation is ungrounded, T2.1 regenerates with the SAME `messages` + same `generateOpts`. A deterministic (low-temp) LLM will reproduce a near-identical ungrounded answer → the regen adds cost but rarely changes the verdict → almost always `low`. The "regen-once" value prop is hollow (and "SEM WORKAROUNDS" — re-running identical input is the workaround).
- **Impact:** the headline self-correction barely corrects; users pay for a 2nd generation that usually doesn't help.
- **Suggested fix:** on regen, append a corrective system message before re-generating: `"Your previous answer included claims not supported by the provided facts. Answer ONLY using the provided facts; omit anything unsupported."` (≤1 added message). This is the minimal Self-RAG corrective signal (no re-retrieve — that's M1).

### EC-2: `self_check` placed on `QueryOptions` leaks an answer-level concern into the query layer
- **Affected task:** T2.1
- **Family:** Boundary
- **Scenario:** T2.1 says "add `self_check?` to `QueryOptions`/`AnswerOptions`". `self_check` is a POST-generation concern; `QueryOptions` is the retrieval layer (`query()` never generates). Mirroring `rerank` (which IS query-level) here is wrong — it would let `pipeline.query()` accept a flag it can never honor.
- **Impact:** confusing API surface; a `query({self_check:true})` silently does nothing.
- **Suggested fix:** add `self_check?: boolean` to `AnswerOptions` ONLY (not `QueryOptions`) — it is an answer-pipeline concern.

## SHOULD TEST

### EC-3: regen path must re-extract citations from the regenerated text
- **Affected task:** T2.1
- **Suggested test:** `test_self_check_regen_reextracts_citations()` — when regen produces different text with different citation markers, the returned `Answer.citations` + `answer` reflect the REGENERATED text (not the discarded first generation). Asserts no stale-citation/text mismatch.

## DOCUMENT

### EC-4: streaming self-check adds latency between the last delta and `done`
- **Affected task:** T2.2
- **Accepted risk:** the groundedness grade is an LLM call that runs AFTER the stream drains and BEFORE the `done` delta — so `self_check=true` streaming has a pause before `done`. Acceptable: deltas already streamed (TTFB unaffected); only the terminal `done` is delayed by one grader call. Documented so consumers don't treat the gap as a hang.

### EC-5: with the stub LLM provider, default `selectGrader` yields fail-soft unset confidence
- **Affected task:** T3.1
- **Accepted risk:** `selectGrader` defaults to `createLlmGrader(llmProvider)`; in CI/dev the `llmProvider` is the deterministic stub, which won't emit a clean yes/no → `GraderError` → fail-soft → `confidence` unset. This is correct (fail-soft), and the API self_check tests inject a STUB GRADER explicitly (via the `grader?` createApp option) rather than relying on the stub LLM. Documented so no one expects confidence from a stub-LLM run.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T2.1 | 3 | 2 (EC-1, EC-2) | 1 (EC-3) | 0 |
| T2.2 | 1 | 0 | 0 | 1 (EC-4) |
| T3.1 | 1 | 0 | 0 | 1 (EC-5) |

**Verdict:** PLAN NEEDS ADJUSTMENT (2 MUST FIX — absorbed into v1.1 below)
