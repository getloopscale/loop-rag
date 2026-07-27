/**
 * v9-M3 T0.2 (ADR D1) — the absolute request deadline for `POST /v1/answers`.
 *
 * Plan: .claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md § T0.2
 *
 * Extracted from `answers.ts` rather than inlined there: the handler was already at
 * 398 LoC against the 500-line budget in `rules/architecture.md`, and the deadline is
 * a distinct responsibility (bounding one logical call) from answering a question.
 */
import { withTimeout } from 'looprag/resilience';

/**
 * Default absolute deadline for one `POST /v1/answers` call.
 *
 * Deliberately GENEROUS (plan Q4): `self_check` / `corrective` /
 * `corrective_web_fallback` chain several sequential LLM calls under one logical
 * request, and a flat ceiling must not bite them. It is still a strict improvement
 * over today, where the only bound is the vendor SDK's own 600s default multiplied
 * by every retry layer underneath it — i.e. no effective ceiling at all.
 *
 * Overridable per deployment via `LOOPKNOWLEDGE_ANSWER_DEADLINE_MS` (read at the
 * composition root, `app.ts`), per plan ADR D4: a wrong threshold must be a config
 * change, not a redeploy. Expected to be tightened once T1.2's per-provider latency
 * measurement exists — tightening it before that would be a guess.
 */
export const DEFAULT_ANSWER_DEADLINE_MS = 300_000; // 5 min

/**
 * The merged request signal fired. Carries WHICH of the two causes fired, so the
 * response is specific rather than a generic failure (`error-handling.md § 2`).
 */
export class RequestAbortedError extends Error {
  constructor(readonly reason: 'deadline_exceeded' | 'client_disconnected') {
    super(`/v1/answers aborted: ${reason}`);
    this.name = 'RequestAbortedError';
  }
}

/** True for the cancellation shape every fetch-based vendor SDK rejects with. */
export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export interface RequestDeadline {
  /** Aborts when the client disconnects OR the deadline fires, whichever is first. */
  readonly signal: AbortSignal;
  /** Rejects with `RequestAbortedError` as soon as `signal` aborts; never resolves.
   * Raced against the pipeline so a provider that ignores its signal cannot hang
   * the request forever — a deadline that only cancels cooperatively is not a
   * ceiling (plan ADR D1). */
  readonly expired: Promise<never>;
  /** Clears the timer and detaches both listeners. MUST run on every path. */
  clear(): void;
}

/**
 * v9-M3 T0.2 — merge the caller signal with an absolute deadline, and expose the
 * merged abort as a rejecting promise so the handler can RACE it.
 *
 * The signal merge itself is NOT implemented here: it is delegated to the shared
 * `withTimeout` promoted in T1.1 from `tavily-web-search.ts`, so exactly one merge
 * implementation exists in the repository (`parsimony-ladder.md` rung 4 / Unbreakable
 * Rule 12). What remains local is the part that is genuinely handler-specific — turning
 * the abort into a typed rejection that names WHICH cause fired, so the response can be
 * a specific 504 or a bodyless 408 rather than a generic failure.
 *
 * Why race at all, rather than just handing the signal down: a provider that ignores its
 * signal would otherwise hang the request forever, and a deadline that only cancels
 * cooperatively is not a ceiling (ADR D1).
 */
export function withRequestDeadline(clientSignal: AbortSignal, timeoutMs: number): RequestDeadline {
  const { signal, clear: clearTimeoutMerge } = withTimeout(clientSignal, timeoutMs);

  let fail!: (err: unknown) => void;
  const expired = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  // The race's losing branch is never awaited; without this it surfaces as an
  // unhandled rejection on every successful request.
  expired.catch(() => undefined);

  const onMergedAbort = (): void => {
    // The client signal is the discriminator: if it fired, the caller went away;
    // otherwise the only other trigger is our own timer.
    fail(new RequestAbortedError(clientSignal.aborted ? 'client_disconnected' : 'deadline_exceeded'));
  };

  if (signal.aborted) onMergedAbort();
  else signal.addEventListener('abort', onMergedAbort, { once: true });

  return {
    signal,
    expired,
    clear(): void {
      clearTimeoutMerge();
      signal.removeEventListener('abort', onMergedAbort);
    },
  };
}

