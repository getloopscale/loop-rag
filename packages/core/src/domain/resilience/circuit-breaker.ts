/**
 * The circuit-breaker PORT (v9-M3 T2.1, ADR D2/D3).
 *
 * The domain declares the contract; the adapter satisfies it (`architecture.md § 2`).
 * There is deliberately NO implementation here and ZERO third-party imports: the
 * concrete breaker is `cockatiel`, and it lives in the private `@usetheo/rag-api`.
 * `@usetheo/rag` is published, so a runtime dependency added here would be a cost
 * imposed on every consumer of the library — and `pnpm --filter @usetheo/rag test:deps`
 * would fail, since it resolves every bare import of shipped source against the
 * manifest. If `cockatiel` is ever replaced, `packages/api/src/server/resilience/` is
 * the entire blast radius.
 */

export type BreakerState = 'closed' | 'open' | 'half-open';

/**
 * Guards one logical external dependency.
 *
 * `execute` takes the work as a function OF a signal rather than a bare thunk so the
 * breaker can hand down a signal that composes the caller's cancellation with its own —
 * that is the seam T0.2's request deadline travels through, and losing it would silently
 * un-cancel every guarded call.
 */
export interface CircuitBreaker {
  execute<T>(fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T>;
  readonly state: BreakerState;
}

/**
 * Rejection because the circuit is open — the call was SHED, never attempted.
 *
 * Typed and carrying its context, per `error-handling.md § 2` ("errors are explicit and
 * typed … not `Error('processing error')`"). The distinction matters to a caller: this
 * is not "the provider failed", it is "we declined to ask", and the right reaction is to
 * back off rather than to retry immediately.
 */
export class BreakerOpenError extends Error {
  override readonly name = 'BreakerOpenError';

  constructor(
    readonly provider: string,
    readonly state: BreakerState,
  ) {
    super(`circuit for provider "${provider}" is ${state}: call shed without contacting the provider`);
  }
}

/**
 * A breaker that guards nothing.
 *
 * Exists so `packages/core` providers can declare an OPTIONAL breaker dependency and
 * still run with no breaker at all — which is what keeps core free of any knowledge of
 * `cockatiel`, and what lets every existing core test run unchanged with no telemetry or
 * resilience stub.
 */
export const PASS_THROUGH_BREAKER: CircuitBreaker = {
  execute<T>(fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    return fn(signal ?? new AbortController().signal);
  },
  state: 'closed',
};
