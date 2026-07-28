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
    /**
     * v9-M3 review F-api-5: how long the caller should wait before retrying, in seconds,
     * so the HTTP boundary can emit a `Retry-After` that follows the CONFIGURED cooldown
     * instead of a hardcoded constant. An operator who lengthens the cooldown otherwise
     * gets clients retrying INTO a still-open circuit — amplifying the very load the
     * breaker exists to shed.
     *
     * An UPPER bound on the remaining wait, not the exact remainder: the adapter knows
     * the configured cooldown but no circuit-breaker library in use exposes "time left in
     * this open period". Over-waiting is the safe direction; under-waiting is not.
     *
     * OPTIONAL because the port does not require an implementation to have a cooldown at
     * all; the boundary falls back to a documented default.
     */
    readonly retryAfterSeconds?: number,
  ) {
    super(`circuit for provider "${provider}" is ${state}: call shed without contacting the provider`);
  }
}

/**
 * The bucket every call with no tenant in scope shares (v9-M3 T2.2, EC-1).
 *
 * ONE shared circuit, deliberately. A per-call throwaway would never accumulate enough
 * failures to open, which is a breaker in name only; a single shared bucket is the
 * honest behaviour for untenanted traffic.
 *
 * It lives here, beside the port, because BOTH sides need it: the core provider resolves
 * the key with it, and the adapter's registry re-exports it. Two literals would drift.
 */
export const UNKNOWN_WORKSPACE = '__unknown__';

/**
 * Lends one circuit per `(provider, workspaceId)` (v9-M3 T2.2, EC-1).
 *
 * The provider is constructed ONCE at the composition root, but the tenant is only
 * knowable per call — so what gets injected is the REGISTRY, never a resolved breaker.
 * Injecting a resolved breaker would compile, and would silently collapse the per-tenant
 * circuit (ADR D2) into the global one D2 explicitly rejects: one noisy tenant denying
 * service to every other.
 *
 * The port declares only what a provider needs. The concrete registry in
 * `@usetheo/rag-api` adds `size()` for its own eviction tests and satisfies this
 * structurally.
 */
export interface BreakerRegistry {
  for(provider: string, workspaceId: string): CircuitBreaker;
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
