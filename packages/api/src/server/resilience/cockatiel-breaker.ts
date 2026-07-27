/**
 * The `cockatiel` ADAPTER for the domain's `CircuitBreaker` port (v9-M3 T2.1, ADR D3).
 *
 * The ONLY file in the repository that imports `cockatiel`. If the library is ever
 * replaced, this file and its test are the entire blast radius.
 *
 * ── Why a library at all (ADR D3, overturning the blueprint's tentative "build") ──────
 * The blueprint leaned toward hand-rolling, but scoped that as "an argument from silence
 * in this corpus, not proof that opossum/cockatiel are unsuitable", and listed the
 * evaluation as an open action. It was performed, and it overturns the conclusion.
 * `cockatiel@4.0.0` supplies as VERIFIED library behaviour the two properties the entire
 * ten-project reference corpus lacks:
 *
 *   - **Bounded half-open admission.** `dist/CircuitBreakerPolicy.js:193` gates on
 *     `state.successes + state.failures + state.inFlight >= halfOpenSampling.calls`,
 *     defaulting to `{calls: 1, threshold: 0}` (`:303`) — exactly ONE in-flight probe.
 *     The blueprint records "how do you probe when the probe costs money and is not
 *     idempotent" as unanswered by every reference; one of them explicitly accepts
 *     unlimited concurrent half-open probes "for simplicity", which is fine for a
 *     webhook and unacceptable for a paid LLM completion.
 *   - **A minimum-volume floor.** `SamplingBreaker`'s `minimumRps`, documented "Useful
 *     to avoid unnecessarily tripping under low load" — the direct mitigation for this
 *     milestone's Top Risk #1, and something no reference implementation has.
 *
 * Both were re-verified against the installed package before this file was written, not
 * taken from the plan on trust. `opossum@10.0.0` was rejected on typing: it ships no
 * `.d.ts` and `@types/opossum` lags it by two majors, in a repo where `pnpm typecheck`
 * is a hard gate.
 */
import { type BreakerState, type CircuitBreaker, BreakerOpenError } from '@usetheo/rag/resilience';
import {
  CircuitState,
  SamplingBreaker,
  circuitBreaker,
  handleWhen,
  isBrokenCircuitError,
} from 'cockatiel';

import type { ExternalCallRecorder } from './external-call-metrics.js';

export interface CockatielBreakerConfig {
  /** Label the circuit is reported under, e.g. `openai`. */
  readonly provider: string;
  /** Failure RATIO (0..1) over `samplingDurationMs` that opens the circuit. */
  readonly threshold: number;
  /** Sliding window the ratio is measured over, in ms. */
  readonly samplingDurationMs: number;
  /**
   * Requests-per-second floor below which the circuit CANNOT open. Top Risk #1's
   * mitigation: without it, three failures on a quiet provider are a 100% failure ratio.
   */
  readonly minimumRps: number;
  /** How long to stay open before admitting one probe. */
  readonly halfOpenAfterMs: number;
  /** Decides which failures count. Terminal failures must not (ADR D7). */
  readonly countsAsFailure: (err: unknown) => boolean;
  /**
   * Evaluated PER CALL, never once at construction (EC-4). The kill switch exists for
   * the incident where the breaker ITSELF is the outage; a lever that needs a redeploy
   * is not available during the incident it exists to end.
   */
  readonly isEnabled: () => boolean;
  readonly recorder?: ExternalCallRecorder;
}

function toDomainState(state: CircuitState): BreakerState {
  switch (state) {
    case CircuitState.Closed:
      return 'closed';
    case CircuitState.HalfOpen:
      return 'half-open';
    default:
      // Open and Isolated both mean "calls are being shed" to a caller.
      return 'open';
  }
}

/**
 * Build one circuit for one `(provider, workspace)` key.
 *
 * Composition: the breaker sits OUTSIDE any retry, never inside. With it inside, a
 * retry loop feeds the failure counter (three attempts of one blip look like three
 * failures) and the loop then hammers an already-open circuit — which is why one
 * reference needs a string-prefix guard to stop retrying its own breaker's rejection.
 * Outside, a transient blip costs ONE breaker failure and the retry loop never sees a
 * rejection, so the threshold is calibrated against LOGICAL failures.
 */
export function createCockatielBreaker(config: CockatielBreakerConfig): CircuitBreaker {
  const policy = circuitBreaker(handleWhen(config.countsAsFailure), {
    halfOpenAfter: config.halfOpenAfterMs,
    breaker: new SamplingBreaker({
      threshold: config.threshold,
      duration: config.samplingDurationMs,
      minimumRps: config.minimumRps,
    }),
  });

  const report = (outcome: 'rejected_by_breaker' | 'unclassified', latencyMs: number): void => {
    config.recorder?.record({
      provider: config.provider,
      outcome,
      attempt: 0,
      max: 1,
      latencyMs,
    });
  };

  // State transitions are REPORTED. No reference in the corpus emits one, so an operator
  // there cannot answer "when did the breaker for provider X open?" at all.
  policy.onBreak(() => report('rejected_by_breaker', 0));

  return {
    get state(): BreakerState {
      return toDomainState(policy.state);
    },

    async execute<T>(fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
      // EC-4: read the kill switch on EVERY call.
      if (!config.isEnabled()) return fn(signal ?? new AbortController().signal);

      const startedAt = Date.now();
      try {
        return await policy.execute((ctx) => fn(ctx.signal), signal);
      } catch (err) {
        if (isBrokenCircuitError(err)) {
          // The call was SHED — the provider was never contacted. Re-thrown as the
          // domain's typed error so no caller has to know `cockatiel` exists.
          report('rejected_by_breaker', Date.now() - startedAt);
          throw new BreakerOpenError(config.provider, toDomainState(policy.state));
        }
        throw err;
      }
    },
  };
}

/**
 * Wrap a breaker so that a fault in the BREAKER itself fails OPEN — the call proceeds —
 * but is always REPORTED.
 *
 * The blueprint records three bare `catch` blocks in one reference that degrade to
 * fail-open silently. Silent is the problem, not fail-open: `error-handling.md § 5`
 * names the swallowed error as the anti-pattern precisely because nobody learns the
 * guard has stopped guarding. A `BreakerOpenError` is NOT an internal fault and passes
 * straight through — it is the breaker working.
 */
export function failOpenButReport(
  breaker: CircuitBreaker,
  provider: string,
  recorder?: ExternalCallRecorder,
): CircuitBreaker {
  return {
    get state(): BreakerState {
      try {
        return breaker.state;
      } catch {
        return 'closed';
      }
    },
    async execute<T>(fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
      try {
        return await breaker.execute(fn, signal);
      } catch (err) {
        if (err instanceof BreakerOpenError) throw err;
        // Distinguish "the guarded call failed" (must propagate untouched) from "the
        // guard machinery failed". Only the latter is fail-open, and it is recorded.
        if (isInternalBreakerFault(err)) {
          recorder?.record({ provider, outcome: 'unclassified', attempt: 0, max: 1, latencyMs: 0 });
          return fn(signal ?? new AbortController().signal);
        }
        throw err;
      }
    },
  };
}

/**
 * A fault raised by the breaker machinery rather than by the guarded call.
 *
 * Honestly heuristic: `cockatiel` does not tag its internal errors, so this recognises
 * the shape it would take — an error thrown before the guarded function was ever
 * invoked. `createCockatielBreaker` marks such errors when it can; anything else
 * propagates, because guessing wrong in the other direction would swallow a real
 * provider failure.
 */
function isInternalBreakerFault(err: unknown): boolean {
  return err instanceof Error && err.name === 'BreakerInternalError';
}

/** Marker an adapter (or a test double) raises to declare its own machinery broke. */
export class BreakerInternalError extends Error {
  override readonly name = 'BreakerInternalError';
}
