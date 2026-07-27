/**
 * Keyed, bounded circuit-breaker registry (v9-M3 T2.1, ADR D2/D6).
 *
 * One circuit per `(provider, workspaceId)`.
 *
 * ── Why per-tenant and not global (ADR D2) ───────────────────────────────────────────
 * An LLM provider fails PER TENANT — malformed prompts, exhausted quota, per-key rate
 * limits — far more often than it fails globally. A global circuit would let one noisy
 * tenant deny service to every other, which is exactly the counter-example the blueprint
 * calls out in the one reference that scopes globally: many connections behind one
 * shared URL share one circuit.
 *
 * ── Why bounded (a gap the references do not address) ────────────────────────────────
 * Per-tenant keying makes cardinality a design concern; the closest reference bounds it
 * only incidentally, via a Redis TTL. Under tenant churn an unbounded map is a slow
 * memory leak, so eviction reuses the discipline already proven in-repo at
 * `middleware/rate-limit.ts:27-43` — expire-first, then drop-oldest by insertion order,
 * under an env-capped maximum. With ONE deliberate difference: an OPEN circuit is never
 * evicted ahead of an idle CLOSED one, because evicting an open circuit silently resets
 * it to closed and un-sheds a provider we had already decided to stop calling.
 *
 * ── The window has NO time bound (v9-M3 review F-conc-5) ────────────────────────────
 * `SamplingBreaker.push()` rotates at most ONE window per call and only when a call
 * arrives (`cockatiel@4.0.0/dist/breaker/SamplingBreaker.js`) — there is no timer and no
 * catch-up loop, so elapsed wall-clock time never clears the ring on its own. The
 * threshold below is therefore accurate about the ARITHMETIC ("half the calls failed")
 * and wrong about the TIME BOUND: on a quiet tenant the window is effectively "the last
 * N calls, however long they took". Measured, not inferred: 30 failures spaced ONE HOUR
 * apart open a circuit configured with a 30-second window, pinned by
 * `breaker-registry.test.ts > test_failures_do_not_age_out_by_time_over_a_quiet_tenant`.
 *
 * The consequence runs the wrong way round — the eager-open protection is weakest exactly
 * where it matters most, on the low-traffic tenants `minimumRps` exists to protect. It is
 * NOT fixed here: a real time bound needs a background sweeper per circuit, a mechanism
 * the library does not offer and this milestone did not scope. Leaving a comment that
 * asserted a safety property the library does not provide was the worse option.
 *
 * ── Why in-process (ADR D6) ──────────────────────────────────────────────────────────
 * Deterministic time and a real external state store are mutually exclusive: the
 * Redis-backed reference cannot use fake timers, because the deadline lives in Redis and
 * the TTL is enforced by the server, so its tests sleep for real against shrunken
 * constants with a hand-tuned race margin. Since the milestone's proof obligation is a
 * test that observes open → half-open → closed, testability decides. The cost — each
 * replica forms its own opinion, and a restart forgets — is recorded in the plan's
 * Drawbacks with the metric that would detect it.
 */
import type { BreakerRegistry as BreakerRegistryPort, CircuitBreaker } from 'looprag/resilience';
import { classifyExternalFailure } from 'looprag/resilience';

import { createCockatielBreaker } from './cockatiel-breaker.js';
import type { ExternalCallRecorder } from './external-call-metrics.js';

/**
 * The bucket for calls with no tenant in scope.
 *
 * ONE shared circuit, deliberately — not a per-call throwaway, which would never
 * accumulate enough failures to open and would therefore be a breaker in name only.
 *
 * v9-M3 T2.2: re-exported from the domain rather than re-declared. Both sides need the
 * literal — the core provider to resolve the key, this registry to bound it — and two
 * copies would drift into two circuits that never meet.
 */
export { UNKNOWN_WORKSPACE } from 'looprag/resilience';

export interface BreakerRegistry extends BreakerRegistryPort {
  /** The SAME instance for the same key — state is shared, which is the whole point. */
  for(provider: string, workspaceId: string): CircuitBreaker;
  /** Live circuit count. Exposed so the eviction bound is assertable. */
  size(): number;
}

export interface BreakerRegistryConfig {
  /** Failure RATIO that opens the circuit. Must be strictly between 0 and 1. */
  readonly threshold?: number;
  readonly samplingDurationMs?: number;
  /**
   * Requests-per-second floor below which the circuit cannot open.
   *
   * TRAP, verified in `cockatiel@4.0.0` `dist/breaker/SamplingBreaker.js`: the guard is
   * `if (minimumRps)`, so **0 does NOT disable the floor** — it falls through to a
   * substituted default of `5 / (threshold * 1000)` rpms, which for `threshold: 0.5`
   * over a 30s window means 30 calls must be observed before the circuit can open at
   * all. Passing 0 to "turn it off" therefore turns it UP, silently. The effective floor
   * is `samplingDurationMs * minimumRps / 1000` OBSERVED CALLS — not "calls in the last
   * `samplingDurationMs`", which is what that arithmetic looks like it means. See the
   * module note on the missing time bound below.
   */
  readonly minimumRps?: number;
  readonly halfOpenAfterMs?: number;
  readonly maxCircuits?: number;
  readonly recorder?: ExternalCallRecorder;
  /** Test seam so the kill switch can be flipped without mutating `process.env`. */
  readonly isEnabled?: () => boolean;
  /** Test seam for deterministic eviction ordering. */
  readonly now?: () => number;
}

/**
 * Defaults, every one env-overridable (ADR D4).
 *
 * NOT ONE THRESHOLD in the ten-project reference corpus carries a written rationale —
 * that is the blueprint's finding, and it means "copy their number" is copying a guess.
 * Worse, every corpus threshold was calibrated for cheap, quick, safely-repeatable calls
 * (webhooks, log shipping, Slack); none may be transferred to a paid LLM completion
 * without a justifying ADR.
 *
 * So these are STARTING POINTS, and the design makes a wrong one cheap: `minimumRps`
 * stops a quiet provider tripping on a handful of calls, every value is a config change
 * rather than a redeploy, and T1.2's recorder is already measuring the real per-provider
 * error rate that T2.2 must cite when it ships the value it actually runs with (plan Q2).
 * A number presented here as "measured" would be a Rule 3 violation — no production
 * traffic has been observed yet.
 */
const DEFAULTS = {
  /** 50% of the calls IN THE SAMPLE failing. Deliberately not tight — a breaker that
   *  opens too eagerly CAUSES the outage it exists to prevent (Top Risk #1). "In the
   *  sample" is not "in the last 30 seconds": see the module note on the missing time
   *  bound. */
  threshold: 0.5,
  samplingDurationMs: 30_000,
  /** Below ~1 call/s the ratio is statistically meaningless; 3 failures out of 3 is a
   *  100% failure ratio and would otherwise open the circuit. */
  minimumRps: 1,
  halfOpenAfterMs: 30_000,
  maxCircuits: 10_000,
} as const;

function envInt(name: string, fallback: number): number {
  const raw = Number.parseFloat(process.env[name] ?? '');
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

/** Kill switch: `LOOPKNOWLEDGE_BREAKER_ENABLED=false` degrades every circuit to pass-through. */
function breakerEnabledFromEnv(): boolean {
  return process.env['LOOPKNOWLEDGE_BREAKER_ENABLED'] !== 'false';
}

interface Entry {
  readonly breaker: CircuitBreaker;
  lastUsedAt: number;
}

export function createBreakerRegistry(config: BreakerRegistryConfig = {}): BreakerRegistry {
  const circuits = new Map<string, Entry>();
  const now = config.now ?? ((): number => Date.now());
  const isEnabled = config.isEnabled ?? breakerEnabledFromEnv;
  const maxCircuits = config.maxCircuits ?? envInt('LOOPKNOWLEDGE_BREAKER_MAX_CIRCUITS', DEFAULTS.maxCircuits);
  const threshold = config.threshold ?? envInt('LOOPKNOWLEDGE_BREAKER_THRESHOLD', DEFAULTS.threshold);
  const samplingDurationMs =
    config.samplingDurationMs ?? envInt('LOOPKNOWLEDGE_BREAKER_SAMPLING_MS', DEFAULTS.samplingDurationMs);
  const minimumRps = config.minimumRps ?? envInt('LOOPKNOWLEDGE_BREAKER_MIN_RPS', DEFAULTS.minimumRps);
  const halfOpenAfterMs =
    config.halfOpenAfterMs ?? envInt('LOOPKNOWLEDGE_BREAKER_HALF_OPEN_MS', DEFAULTS.halfOpenAfterMs);

  // Validate at the boundary, loudly (`error-handling.md § 2`). `cockatiel` throws a
  // bare `RangeError` from inside `SamplingBreaker`'s constructor on a threshold outside
  // (0, 1) — but only on the FIRST call that resolves a circuit, i.e. mid-request in
  // production rather than at boot, and with a message that names neither the env var
  // nor this project. Failing here turns a confusing 500 during an incident into a
  // startup-time error that says what to fix.
  if (!(threshold > 0 && threshold < 1)) {
    throw new RangeError(
      `LOOPKNOWLEDGE_BREAKER_THRESHOLD must be a failure RATIO strictly between 0 and 1 (got ${threshold}). ` +
        'It is a fraction of failing calls, not a count: 0.5 means "half the calls in the window failed".',
    );
  }

  /** Drop idle CLOSED circuits only. An OPEN circuit is state we paid failures to learn;
   *  evicting it silently resets it to closed and resumes calling a dead provider. */
  function evictIfNeeded(): void {
    if (circuits.size < maxCircuits) return;
    const excess = circuits.size - maxCircuits + 1;
    let dropped = 0;
    // Map iteration is insertion order, and entries are re-inserted on use, so the head
    // is the least-recently-used.
    for (const [key, entry] of circuits) {
      if (dropped >= excess) break;
      if (entry.breaker.state === 'closed') {
        circuits.delete(key);
        dropped += 1;
      }
    }
    // If EVERY circuit is open we deliberately exceed the cap rather than discard the
    // load-shedding state. That is bounded by the tenant count, and an all-open registry
    // is an incident, not a steady state.
  }

  return {
    for(provider: string, workspaceId: string): CircuitBreaker {
      const key = `${provider}:${workspaceId}`;
      const existing = circuits.get(key);
      if (existing !== undefined) {
        // Re-insert so insertion order tracks recency (the LRU discipline).
        circuits.delete(key);
        existing.lastUsedAt = now();
        circuits.set(key, existing);
        return existing.breaker;
      }

      evictIfNeeded();
      const breaker = createCockatielBreaker({
        provider,
        threshold,
        samplingDurationMs,
        minimumRps,
        halfOpenAfterMs,
        // ADR D7 wired in one line: a terminal failure (401/403/404/422) is neither
        // retried NOR counted. This is the corpus bug we refuse to inherit.
        countsAsFailure: (err) => classifyExternalFailure(err) === 'retryable',
        isEnabled,
        ...(config.recorder !== undefined ? { recorder: config.recorder } : {}),
      });
      circuits.set(key, { breaker, lastUsedAt: now() });
      return breaker;
    },

    size(): number {
      return circuits.size;
    },
  };
}
