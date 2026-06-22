# Edge Case Review — r4-api-dogfood-live-foundation

Date: 2026-06-22
Tasks analyzed: 3 (T1.1, T1.2, T1.3)
Edge cases found: 5 (MUST FIX: 1, SHOULD TEST: 1, DOCUMENT: 3)

## MUST FIX

### EC-1: `boss.stop()` can hang the runner → breaks the "always exit 0" WARN-only invariant
- **Affected task:** T1.2
- **Family:** Resource / Timing
- **Scenario:** The runner boots an in-process pg-boss worker and must `boss.stop()` in teardown. A graceful `boss.stop()` waits for in-flight jobs + maintenance; if a job is wedged (e.g. an OpenAI call hanging, a stuck maintenance lock), `boss.stop()` never resolves and the runner process **hangs forever** — violating `dogfood-run-golden-rule § 4` (runner ALWAYS exits 0) and wedging CI/dev.
- **Impact:** runner never returns; the live gate can't complete; CI hangs.
- **Suggested fix:** bound teardown — `await Promise.race([boss.stop({ graceful: false }), sleep(5000)])` in the `finally`, and keep the existing `process.exit(0)` in the auto-run path so the process terminates even if stop is slow. (Plan: add to T1.2 the bounded-stop requirement + a unit test that a slow `boss.stop` does not prevent teardown completion.)

## SHOULD TEST

### EC-2: `costUsd` with an unknown / stub model must return 0, never NaN/throw
- **Affected task:** T1.1
- **Family:** Input / Format
- **Scenario:** When `OPENAI_API_KEY` is absent, `selectEmbedder`/`selectLlmProvider` return STUB providers whose `model` is `'stub'` (not in `PRICING`). The metering embedder still tiktoken-counts inputs (tokens_in > 0), so `costUsd` is called with `model='stub'`. If `PRICING['stub']` is undefined, `tokens/1000 * undefined.inPer1k` → NaN/throw, corrupting the evidence ledger.
- **Suggested test:** `test_costusd_unknown_model_returns_zero()` — `costUsd(1000, 500, 'stub')` (and any unlisted model) → `0`, no throw, no NaN. Fix: `const p = PRICING[model]; if (!p) return 0;`.

## DOCUMENT

### EC-3: streaming LLM usage may under-count (OpenAI needs `stream_options.include_usage`)
- **Affected task:** T1.1 / T1.3
- **Accepted risk:** `LlmDelta.usage` is "present only on the final delta when upstream reports". OpenAI streaming does NOT emit usage unless `stream_options:{include_usage:true}` was sent — which is the lib's concern, not this slice's. So streaming-answer LLM token cost may read 0 even when tokens were spent. **For THIS foundation slice it does not affect the Goal gate**: the live run exercises s002 (ingest → embeddings, no streaming LLM), so `openai_cost_usd > 0` comes from real embedding tokens. Documented so future answer-stream scenarios know to verify provider usage emission. Note added to the plan's Drawbacks.

### EC-4: stub embedder → tokens_in > 0 but cost 0 (honest, not a bug)
- **Affected task:** T1.3
- **Accepted risk:** Without an OpenAI key, the metering embedder counts input tokens (real count) but `costUsd('stub') = 0` (EC-2 fix). The evidence then shows non-zero tokens + zero cost — which is HONEST (the stub costs nothing). The live Goal gate (`openai_cost_usd > 0`) is only satisfiable with a real key (authorized), so a zero-cost run correctly signals "ran on stub" rather than falsely claiming OpenAI usage.

### EC-5: leftover pg-boss jobs across runs
- **Affected task:** T1.2
- **Accepted risk:** pg-boss persists jobs in the shared dev DB. A previous run's completed jobs remain but won't reprocess (terminal state); each run seeds its own documents with fresh ids, so a stale job can't corrupt a new run's corpus. Acceptable; no cleanup needed. If noise accumulates, `boss.deleteQueue`/maintenance is a future ops concern, not a correctness issue.

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 2 | 0 | 1 (EC-2) | 1 (EC-3) |
| T1.2 | 2 | 1 (EC-1) | 0 | 1 (EC-5) |
| T1.3 | 1 | 0 | 0 | 1 (EC-4) |

**Verdict:** PLAN NEEDS ADJUSTMENT — absorb EC-1 (bounded `boss.stop` so the runner always exits — protects the WARN-only invariant) as a T1.2 requirement + test, and EC-2 (`costUsd` unknown-model → 0) into T1.1's TDD. EC-3/EC-4/EC-5 are documentation notes. No structural redesign.
