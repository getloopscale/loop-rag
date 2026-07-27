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
import { type BreakerState, type CircuitBreaker, BreakerOpenError } from 'looprag/resilience';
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

  // Narrowed to the ONE outcome this adapter can produce. `unclassified` used to be
  // reachable from here through the deleted fail-open wrapper; keeping it in the union
  // would advertise an outcome no code path can emit (`answer-outcome.ts:31` remains its
  // real producer, on the handler path).
  const report = (outcome: 'rejected_by_breaker', latencyMs: number): void => {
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
          // review F-api-5: the cooldown the circuit was CONFIGURED with rides along, so
          // `Retry-After` follows `LOOPKNOWLEDGE_BREAKER_HALF_OPEN_MS` instead of a constant.
          // Rounded UP — telling a client to come back early is the failure mode that
          // amplifies load.
          throw new BreakerOpenError(
            config.provider,
            toDomainState(policy.state),
            Math.ceil(config.halfOpenAfterMs / 1000),
          );
        }
        // FAIL CLOSED, deliberately (v9-M3 review F-arch-4 / F-wire-5). Anything else
        // propagates UNTOUCHED and the guarded call is never re-run.
        //
        // A `failOpenButReport` wrapper used to sit above this, re-running the call when
        // it judged the error to be a fault of the guard rather than of the guarded call.
        // It was deleted because it had no production trigger: `cockatiel` does not tag
        // its internal errors, the only thing that ever threw the marker it looked for
        // was a test double, and this adapter — whose docstring claimed it "marks such
        // errors when it can" — never marked anything. So a real machinery fault would
        // have counted toward OPENING the circuit anyway; the guard already failed closed
        // on its own bug while a comment said otherwise.
        //
        // It is not re-implementable by inference either: the only signal available is
        // "the error escaped before `fn` ran", and cancellation (`TaskCancelledError`
        // from a parked half-open caller) has exactly that shape. Guessing wrong there
        // would mean calling a paid vendor API after the caller had already cancelled —
        // strictly worse than the outage the fail-open was meant to avoid.
        throw err;
      }
    },
  };
}
