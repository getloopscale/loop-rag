/**
 * Merge a caller `AbortSignal` with a timeout (v9-M3 T1.1).
 *
 * PROMOTED, not written: this is the helper that lived privately in
 * `tavily-web-search.ts:69-85` since the crag-web-fallback milestone. It already merged
 * a caller signal with a timeout controller, guarded the already-aborted case, and
 * returned a `clear()` so neither the timer nor the listener leaks. It moves here rather
 * than being written a second time (`parsimony-ladder.md` rung 4).
 *
 * Call-site count, corrected (v9-M3 review F-wire-7): when T1.1 promoted this it claimed
 * "three call sites", and there were TWO — here's caller `tavily-web-search.ts:88` and
 * `api/.../request-deadline.ts:72`. The promotion was still right (it was a MOVE, not a
 * copy: nothing was duplicated to justify it), but the Rule-of-3 arithmetic quoted for it
 * did not hold. It holds now — `worker-stage-executor.ts` became the third in the same
 * review round — and the record says which was true when.
 *
 * Why not `AbortSignal.any([caller, AbortSignal.timeout(ms)])`, which is stdlib (rung 2)
 * and IS what `@usetheo/rag-sdk` uses: `AbortSignal.timeout` cannot be cancelled. Its
 * timer is unref'd, so it never holds the event loop open — that is why the SDK can use
 * it freely — but the closure is retained until it fires. On a server bounding a
 * multi-minute call at request concurrency, that is `RPS × timeoutMs` live timers at
 * steady state. `clearTimeout` releases on completion, and it is also what makes "no
 * leaked timer" assertable in a test.
 */

/**
 * @param signal    the caller's signal, if any. When already aborted, the returned
 *                  signal is aborted synchronously — callers relying on a
 *                  short-circuit see it immediately.
 * @param timeoutMs the deadline, in milliseconds.
 * @returns the merged signal, and a `clear()` that releases the timer and detaches the
 *          caller listener. `clear()` MUST run on every path (typically from a
 *          `finally`); it is safe to call more than once.
 */
export function withTimeout(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  if (signal !== undefined) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const clear = (): void => {
    clearTimeout(timer);
    if (signal !== undefined) signal.removeEventListener('abort', onAbort);
  };
  return { signal: controller.signal, clear };
}
