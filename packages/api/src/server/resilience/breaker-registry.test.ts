/**
 * v9-M3 T2.1 — circuit-breaker adapter + bounded keyed registry.
 *
 * Plan: .claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md § T2.1
 *
 * The load-bearing assertion in this file is
 * `expect(providerCall).not.toHaveBeenCalled()` while the circuit is open. The blueprint
 * records that NO reference in the ten-project corpus makes it: they all assert that the
 * call REJECTS, which a breaker that rejects *after* contacting the provider would also
 * satisfy: and that breaker sheds no load at all. "It is not enough for the class to exist" is not
 * closed without it.
 *
 * Timing is driven by fake timers throughout. That is only possible because the registry
 * is in-process (ADR D6): the Redis-backed reference cannot use them, so its tests sleep
 * for real against shrunken constants with a hand-tuned race margin.
 */
import { BreakerOpenError } from 'looprag-core/resilience';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBreakerRegistry } from './breaker-registry.js';
import { createExternalCallRecorder } from './external-call-metrics.js';

/** A registry tuned so a handful of calls can drive it deterministically. */
function registry(over: Parameters<typeof createBreakerRegistry>[0] = {}) {
  return createBreakerRegistry({
    threshold: 0.5,
    samplingDurationMs: 10_000,
    // The effective floor is `samplingDurationMs * minimumRps / 1000` = 5 calls, so ten
    // failures can open the circuit deterministically. NOTE: 0 would NOT mean "no
    // floor" — cockatiel treats 0 as absent and substitutes a LARGER default (see the
    // trap documented on BreakerRegistryConfig.minimumRps).
    minimumRps: 0.5,
    halfOpenAfterMs: 10_000,
    isEnabled: () => true,
    ...over,
  });
}

/** Drive `n` retryable (503) failures through a breaker, swallowing the rejections. */
async function fail(breaker: { execute: (fn: () => Promise<never>) => Promise<unknown> }, n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await breaker
      .execute(async () => {
        throw Object.assign(new Error('brownout'), { status: 503 });
      })
      .catch(() => undefined);
  }
}

describe('circuit breaker — the four state transitions', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('test_breaker_opens_after_sustained_retryable_failures', async () => {
    const b = registry().for('openai', 'ws_1');
    expect(b.state).toBe('closed');

    await fail(b, 10);

    expect(b.state).toBe('open');
  });

  it('test_breaker_blocks_the_call_while_open', async () => {
    // THE GOAL ASSERTION. Rejecting is necessary but NOT sufficient: a breaker that
    // rejects after calling the provider sheds nothing and still burns tokens.
    const b = registry().for('openai', 'ws_1');
    await fail(b, 10);
    expect(b.state).toBe('open');

    const providerCall = vi.fn(async () => 'never');
    await expect(b.execute(providerCall)).rejects.toBeInstanceOf(BreakerOpenError);

    expect(providerCall).not.toHaveBeenCalled();
  });

  it('the shed rejection is the domain error, carrying provider and state', async () => {
    // No caller should have to know `cockatiel` exists to handle this.
    const b = registry().for('openai', 'ws_1');
    await fail(b, 10);

    const err = await b.execute(async () => 'x').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(BreakerOpenError);
    expect((err as BreakerOpenError).provider).toBe('openai');
    expect((err as BreakerOpenError).state).toBe('open');
  });

  it('test_breaker_half_opens_after_cooldown_and_closes_when_the_probe_succeeds', async () => {
    const b = registry().for('openai', 'ws_1');
    await fail(b, 10);
    expect(b.state).toBe('open');

    await vi.advanceTimersByTimeAsync(10_001);

    // The probe is admitted (the provider IS called) and succeeds → closed.
    const probe = vi.fn(async () => 'recovered');
    await expect(b.execute(probe)).resolves.toBe('recovered');
    expect(probe).toHaveBeenCalledTimes(1);
    expect(b.state).toBe('closed');
  });

  it('test_breaker_reopens_when_the_half_open_probe_fails', async () => {
    const b = registry().for('openai', 'ws_1');
    await fail(b, 10);
    await vi.advanceTimersByTimeAsync(10_001);

    await fail(b, 1); // the probe itself fails

    expect(b.state).toBe('open');
  });

  it('test_breaker_admits_only_one_concurrent_half_open_probe', async () => {
    // The paid-probe guarantee, and the property one reference explicitly declines
    // ("we accept that multiple concurrent calls may enter HALF_OPEN, for simplicity").
    // Acceptable for a webhook; not for a non-idempotent LLM completion that costs money.
    //
    // Verified mechanism (`cockatiel@4.0.0` dist/CircuitBreakerPolicy.js:193-197): excess
    // half-open callers are NOT rejected — they PARK on `state.decision.promise` and
    // re-execute once the single probe returns a verdict. So the invariant to assert is
    // "exactly one provider invocation WHILE THE VERDICT IS PENDING", not "the others
    // reject". This test originally asserted rejection; the source says otherwise, and
    // parking is the better design — the waiters get the real answer instead of a
    // spurious error.
    const b = registry().for('openai', 'ws_1');
    await fail(b, 10);
    await vi.advanceTimersByTimeAsync(10_001);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const providerCall = vi.fn(async () => {
      await gate;
      return 'ok';
    });

    const results = Promise.allSettled([b.execute(providerCall), b.execute(providerCall), b.execute(providerCall)]);
    await vi.advanceTimersByTimeAsync(0);

    // THE assertion: three concurrent callers, ONE paid call to the provider.
    expect(providerCall).toHaveBeenCalledTimes(1);
    expect(b.state).toBe('half-open');

    release();
    const settled = await results;
    // The probe succeeded, so the parked callers are then served normally.
    expect(settled.every((r) => r.status === 'fulfilled')).toBe(true);
  });

  it('when the half-open probe FAILS, the parked callers are shed without a second paid call', async () => {
    // The complement, and the case that actually protects the wallet: if the provider is
    // still down, callers queued behind the probe must NOT each become another paid
    // attempt against a provider we just re-confirmed is broken.
    const b = registry().for('openai', 'ws_1');
    await fail(b, 10);
    await vi.advanceTimersByTimeAsync(10_001);

    let rejectProbe!: (e: unknown) => void;
    const gate = new Promise<never>((_resolve, reject) => {
      rejectProbe = reject;
    });
    const providerCall = vi.fn(async () => gate);

    const results = Promise.allSettled([b.execute(providerCall), b.execute(providerCall), b.execute(providerCall)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(providerCall).toHaveBeenCalledTimes(1);

    rejectProbe(Object.assign(new Error('still down'), { status: 503 }));
    const settled = await results;

    // Still exactly ONE paid call, and the circuit is open again.
    expect(providerCall).toHaveBeenCalledTimes(1);
    expect(b.state).toBe('open');
    expect(settled.filter((r) => r.status === 'rejected')).toHaveLength(3);
  });
});

describe('circuit breaker — what must NOT open it', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('test_breaker_does_not_count_terminal_failures_toward_opening', async () => {
    // ADR D7, and the corpus bug encoded as a test. Every breaker in the reference
    // corpus counts non-retryable failures toward tripping; one declares 3xx/4xx
    // permanently non-retryable and counts them anyway. A tenant with a bad credential
    // returning a steady 401 would then deny service for a condition retrying could
    // never fix — and `error-handling.md § 2` forbids conflating the two.
    const b = registry().for('openai', 'ws_1');

    for (let i = 0; i < 50; i += 1) {
      await b
        .execute(async () => {
          throw Object.assign(new Error('bad key'), { status: 401 });
        })
        .catch(() => undefined);
    }

    expect(b.state).toBe('closed');
  });

  it('test_breaker_does_not_open_below_minimum_volume', async () => {
    // Top Risk #1 encoded as a test: a quiet provider must not trip on a handful of
    // calls just because 3 out of 3 is a 100% failure ratio.
    const b = registry({ minimumRps: 100 }).for('openai', 'ws_1');

    await fail(b, 5);

    expect(b.state).toBe('closed');
  });

  it('a deadline abort does not count toward opening the circuit', async () => {
    // Self-inflicted-outage guard: if OUR deadline counted, a slow-but-healthy provider
    // would trip its own breaker. The classifier keeps aborts terminal.
    const b = registry().for('openai', 'ws_1');

    for (let i = 0; i < 20; i += 1) {
      await b
        .execute(async () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          throw e;
        })
        .catch(() => undefined);
    }

    expect(b.state).toBe('closed');
  });
});

describe('circuit breaker — kill switch and fail-closed', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('test_breaker_disabled_by_kill_switch_is_pass_through', async () => {
    const b = registry({ isEnabled: () => false }).for('openai', 'ws_1');

    await fail(b, 20);

    const providerCall = vi.fn(async () => 'ok');
    await expect(b.execute(providerCall)).resolves.toBe('ok');
    expect(providerCall).toHaveBeenCalledTimes(1);
  });

  it('test_kill_switch_takes_effect_without_reconstructing_the_registry', async () => {
    // EC-4. The kill switch exists for the incident where the breaker ITSELF is the
    // outage. Read once at construction, the lever would need a redeploy — during the
    // very incident it exists to end. So: open a circuit, THEN flip the flag, then call
    // the SAME instance.
    let enabled = true;
    const b = registry({ isEnabled: () => enabled }).for('openai', 'ws_1');
    await fail(b, 10);
    expect(b.state).toBe('open');

    enabled = false;

    const providerCall = vi.fn(async () => 'ok');
    await expect(b.execute(providerCall)).resolves.toBe('ok');
    expect(providerCall).toHaveBeenCalledTimes(1);
  });

  it('test_breaker_fails_CLOSED_on_a_fault_of_its_own_machinery', async () => {
    // v9-M3 review F-arch-4 / F-wire-5. There used to be a `failOpenButReport` wrapper
    // here that, on an error it judged to be a fault of the GUARD rather than of the
    // guarded call, re-ran the call (fail-open) and recorded it. It was DELETED, because
    // it had no production trigger: the only thing that ever threw the marker it looked
    // for (`BreakerInternalError`) was a test double in this very file, and
    // `createCockatielBreaker` — whose docstring claimed it "marks such errors when it
    // can" — never marked anything. The branch's own docstring described behaviour the
    // code did not have.
    //
    // The guard now fails CLOSED on its own bug, and that is what this pins. The error
    // used is deliberately the exact shape the deleted branch used to intercept: if
    // fail-open is ever re-introduced, the call would run a SECOND time and this dies.
    const providerCall = vi.fn(() => {
      const err = new Error('policy exploded');
      err.name = 'BreakerInternalError';
      return Promise.reject(err);
    });
    const b = registry().for('openai', 'ws_1');

    await expect(b.execute(providerCall)).rejects.toThrow('policy exploded');

    // Exactly ONE invocation — no silent retry, no fail-open second attempt.
    expect(providerCall).toHaveBeenCalledTimes(1);
  });

  it('a shed call carries the configured cooldown so the boundary can emit Retry-After', async () => {
    // review F-api-5: the header used to be the literal `30` while the cooldown is
    // env-overridable, so the API could instruct clients to retry into a still-open
    // circuit. The value is an UPPER bound on the remaining wait (cockatiel exposes no
    // remaining-time accessor), which is the safe direction: never too early.
    const b = registry({ halfOpenAfterMs: 45_000 }).for('openai', 'ws_1');
    await fail(b, 10);
    expect(b.state).toBe('open');

    const shed = await b.execute(() => Promise.resolve('never')).catch((e: unknown) => e);

    expect(shed).toBeInstanceOf(BreakerOpenError);
    expect((shed as BreakerOpenError).retryAfterSeconds).toBe(45);
  });

  it('a failure of the GUARDED CALL propagates untouched', async () => {
    // The companion property: failing closed must not mean re-typing or swallowing a
    // real provider failure. The caller sees its own error, unchanged.
    const b = registry().for('openai', 'ws_1');
    const boom = Object.assign(new Error('brownout'), { status: 503 });

    await expect(b.execute(() => Promise.reject(boom))).rejects.toBe(boom);
  });
});

/**
 * v9-M3 review F-conc-5 — the sliding window does NOT age failures out by time.
 *
 * This is a PROPERTY OF THE LIBRARY, pinned here so it is a documented decision instead
 * of a surprise during an incident. `SamplingBreaker.push()`
 * (`cockatiel@4.0.0/dist/breaker/SamplingBreaker.js`) rotates AT MOST ONE window per
 * call, and only when a call arrives:
 *
 *     const now = Date.now();
 *     let window = this.windows[this.currentWindow];
 *     if (now - window.startedAt >= this.windowSize) { window = this.rotateWindow(now); }
 *
 * There is no timer and no catch-up loop, so elapsed wall-clock time never clears the
 * ring on its own. "50% of calls over a 30s window" is therefore accurate about the
 * ARITHMETIC and wrong about the TIME BOUND: on a quiet tenant the window is effectively
 * "the last N calls, however long they took".
 *
 * Consequence, and it is the wrong way round: the eager-open protection (`minimumRps`)
 * is weakest exactly where it matters most. A low-traffic tenant accumulates failures
 * indefinitely until it crosses the volume floor, then opens on a "failure rate" computed
 * over calls that span hours.
 *
 * NOT FIXED HERE, deliberately. A real time bound needs a background sweeper per circuit
 * — a mechanism `cockatiel` does not offer and this milestone did not scope — and the
 * honest interim is a comment that matches the code plus this test, which fails loudly if
 * an upgrade ever changes the behaviour.
 */
describe('sampling window — no time bound (review F-conc-5)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('test_failures_do_not_age_out_by_time_over_a_quiet_tenant', async () => {
    // The registry's own defaults: 30s window, minimumRps 1 → a floor of 30 calls.
    const b = registry({
      threshold: 0.5,
      samplingDurationMs: 30_000,
      minimumRps: 1,
      halfOpenAfterMs: 30_000,
    }).for('openai', 'ws_quiet');

    // Thirty failures, ONE HOUR APART. Under a genuine 30-second window not one of them
    // would still be in scope when the next arrives, and the circuit could never open.
    for (let i = 0; i < 30; i += 1) {
      await fail(b, 1);
      if (i < 29) await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    }

    expect(b.state).toBe('open');
  });
});

describe('breaker registry — keying and bounds', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('test_registry_isolates_state_per_provider_and_workspace', async () => {
    // ADR D2: one noisy tenant must not deny service to every other.
    const r = registry();
    await fail(r.for('openai', 'ws_1'), 10);

    expect(r.for('openai', 'ws_1').state).toBe('open');
    expect(r.for('openai', 'ws_2').state).toBe('closed');
    expect(r.for('anthropic', 'ws_1').state).toBe('closed');
  });

  it('returns the SAME instance per key — state is shared, which is the point', () => {
    const r = registry();
    expect(r.for('openai', 'ws_1')).toBe(r.for('openai', 'ws_1'));
    expect(r.for('openai', 'ws_1')).not.toBe(r.for('openai', 'ws_2'));
  });

  it('test_registry_evicts_under_the_configured_cap', () => {
    const r = registry({ maxCircuits: 5 });

    for (let i = 0; i < 50; i += 1) r.for('openai', `ws_${i}`);

    expect(r.size()).toBeLessThanOrEqual(5);
  });

  it('test_registry_never_evicts_an_open_circuit_ahead_of_an_idle_closed_one', async () => {
    // Negative case. Evicting an OPEN circuit silently resets it to closed and resumes
    // calling a provider we had already paid failures to learn was down.
    const r = registry({ maxCircuits: 3 });
    await fail(r.for('openai', 'ws_open'), 10);
    expect(r.for('openai', 'ws_open').state).toBe('open');

    for (let i = 0; i < 20; i += 1) r.for('openai', `filler_${i}`);

    expect(r.for('openai', 'ws_open').state).toBe('open');
  });

  it('untenanted calls share ONE circuit, not a per-call throwaway', () => {
    // A throwaway circuit per call could never accumulate enough failures to open — a
    // breaker in name only.
    const r = registry();
    expect(r.for('openai', '__unknown__')).toBe(r.for('openai', '__unknown__'));
  });

  // --- Concurrency (plan § T2.1 Concurrency tests) ---------------------------

  it('concurrent first use of one key yields the SAME instance', async () => {
    // A lost update here would hand each request its own circuit, making the breaker
    // inert — a failure no sequential test can see.
    const r = registry();

    const instances = await Promise.all(
      Array.from({ length: 50 }, async () => {
        await Promise.resolve();
        return r.for('openai', 'ws_1');
      }),
    );

    expect(new Set(instances).size).toBe(1);
    expect(r.size()).toBe(1);
  });

  it('N concurrent failing calls open the circuit exactly once', async () => {
    const recorder = createExternalCallRecorder();
    const r = registry({ recorder });
    const b = r.for('openai', 'ws_1');

    await Promise.all(
      Array.from({ length: 30 }, async () =>
        b.execute(async () => {
          throw Object.assign(new Error('brownout'), { status: 503 });
        }).catch(() => undefined),
      ),
    );

    expect(b.state).toBe('open');
    // The transition is observable — no reference in the corpus emits one at all.
    expect(recorder.snapshot().get('openai:rejected_by_breaker')).toBeGreaterThanOrEqual(1);
  });

  it('cancellation propagates through the breaker to the guarded call', async () => {
    // T0.2's deadline seam must survive the new layer: the signal has to reach the work.
    const r = registry();
    const b = r.for('openai', 'ws_1');
    const ac = new AbortController();
    let seen: AbortSignal | undefined;

    const inflight = b
      .execute(async (signal) => {
        seen = signal;
        await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        });
        return 'never';
      }, ac.signal)
      .catch(() => undefined);

    await vi.advanceTimersByTimeAsync(0);
    ac.abort();
    await inflight;

    expect(seen).toBeDefined();
    expect(seen?.aborted).toBe(true);
  });
});

describe('breaker registry — configuration is validated at the boundary', () => {
  it('rejects a threshold outside (0, 1) with a message naming the env var', () => {
    // Negative case. `cockatiel` itself throws a bare RangeError naming neither this
    // project nor the variable — and only on the first call that resolves a circuit,
    // i.e. mid-request during production traffic rather than at startup.
    for (const bad of [0, 1, 1.5, -0.2]) {
      expect(() => createBreakerRegistry({ threshold: bad }), `threshold ${bad}`).toThrow(
        /LOOPRAG_BREAKER_THRESHOLD/,
      );
    }
    expect(() => createBreakerRegistry({ threshold: 0.5 })).not.toThrow();
  });

  it('minimumRps: 0 does NOT disable the volume floor — it raises it', () => {
    // Pins the library trap so a future contributor who "turns the floor off" finds out
    // here rather than by watching a circuit never open in production. With threshold
    // 0.5 the substituted default demands 5/(0.5*1000) rpms => 50 calls over a 10s
    // window before the circuit can open at all.
    const b = createBreakerRegistry({
      threshold: 0.5, samplingDurationMs: 10_000, minimumRps: 0,
      halfOpenAfterMs: 10_000, isEnabled: () => true,
    }).for('openai', 'ws_1');

    return fail(b, 20).then(() => {
      expect(b.state).toBe('closed');
    });
  });
});
