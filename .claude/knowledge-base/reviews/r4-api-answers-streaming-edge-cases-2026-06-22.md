# Edge Case Review — r4-api-answers-streaming

Date: 2026-06-22
Tasks analyzed: 2 (T1.1, T1.2)
Edge cases found: 3 (MUST FIX: 0, SHOULD TEST: 2, DOCUMENT: 1)

## MUST FIX

(none — pre-stream validation (400/422/404 as JSON) is identical to the proven `answers.ts` chain; the lib `answerStream` is implemented + tested; mid-stream errors and abort are already first-class in the plan's ADRs D3/D4.)

## SHOULD TEST

### EC-1: `writeSSE` after client abort must not be attempted
- **Affected task:** T1.1
- **Family:** Timing / State
- **Scenario:** The client disconnects mid-stream. `onAbort` fires (aborting the signal), but the `for await` loop may already be holding a buffered `delta` and call `stream.writeSSE(...)` on a now-closed stream. `writeSSE` on a closed/aborted stream can reject, which then re-enters the catch and attempts an `event: error` write on the same closed stream.
- **Impact:** Noisy rejection / wasted work after the client is gone (no process crash — `streamSSE`'s `onError` backstops — but sloppy and untidy).
- **Suggested fix:** Guard the loop: `for await (const d of ...) { if (stream.aborted) break; await stream.writeSSE(...); }` AND skip the error-frame write when `stream.aborted`. Test: after invoking the captured `onAbort`, assert no further `writeSSE` occurs.

### EC-2: `classifyStreamError` must have a default arm
- **Affected task:** T1.1
- **Family:** Format / State
- **Scenario:** An unexpected (non-domain) error is thrown mid-stream (e.g. a TypeError in the lib). `classifyStreamError` must still produce a valid string so the `event: error` frame is well-formed — it must never throw while building the error report.
- **Suggested test:** `test_stream_unexpected_error_emits_generic_error_event` — stub `answerStream` throws a plain `Error('boom')`; assert the body contains `event: error` with a generic code (e.g. `internal_error`), not a crash.

## DOCUMENT

### EC-3: `JSON.stringify` makes the SSE `data` field newline-safe
- **Accepted risk / note:** The SSE wire format treats a raw `\n` inside `data:` as a frame-internal line break. Because every frame's `data` is `JSON.stringify(delta)`, any newline inside the LLM text is escaped to the two-character sequence `\n` (backslash-n) in the serialized JSON — there are no raw newlines in the payload, so Hono's `writeSSE` framing stays correct. No code change needed; documented so a future maintainer doesn't switch to raw-string `data` (which WOULD break framing on multi-line answers).

## Summary

| Task | Edges found | MUST FIX | SHOULD TEST | DOCUMENT |
|------|-------------|----------|-------------|----------|
| T1.1 | 3 | 0 | 2 (EC-1, EC-2) | 1 (EC-3) |
| T1.2 | 0 | 0 | 0 | 0 |

**Verdict:** PLAN OK — absorb EC-1 (writeSSE-after-abort guard) and EC-2 (classify default arm) into T1.1's TDD as required tests; EC-3 is a documentation note only. No MUST FIX, no structural change.
