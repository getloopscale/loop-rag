/**
 * v9-M3 T2.1 — the circuit-breaker PORT.
 *
 * The port has no implementation (that is the point — `architecture.md § 2`), so what
 * is testable here is the typed error's contract and the pass-through default. Both are
 * consumed by `packages/api`'s adapter and, from T2.2, by the core providers.
 */
import { describe, expect, it, vi } from 'vitest';

import { BreakerOpenError, PASS_THROUGH_BREAKER } from './circuit-breaker.js';

describe('BreakerOpenError', () => {
  it('carries the provider and state, and says the call was never attempted', () => {
    // `error-handling.md § 2`: explicit and typed, with enough context to diagnose
    // without a debugger. A caller must be able to tell "we declined to ask" apart from
    // "the provider failed" — the correct reaction differs (back off vs. retry).
    const err = new BreakerOpenError('openai', 'open');

    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('BreakerOpenError');
    expect(err.provider).toBe('openai');
    expect(err.state).toBe('open');
    expect(err.message).toContain('openai');
    expect(err.message).toContain('without contacting the provider');
  });
});

describe('PASS_THROUGH_BREAKER', () => {
  it('invokes the work and reports itself closed', async () => {
    const work = vi.fn(async () => 'result');

    await expect(PASS_THROUGH_BREAKER.execute(work)).resolves.toBe('result');

    expect(work).toHaveBeenCalledTimes(1);
    expect(PASS_THROUGH_BREAKER.state).toBe('closed');
  });

  it('forwards the caller signal to the work', async () => {
    // The signal seam is load-bearing: it is how T0.2's request deadline reaches the
    // vendor call. A pass-through that dropped it would silently un-cancel every call
    // in the default (no-breaker) configuration — which is how core runs today.
    const ac = new AbortController();
    let seen: AbortSignal | undefined;

    await PASS_THROUGH_BREAKER.execute(async (signal) => {
      seen = signal;
      return 'ok';
    }, ac.signal);

    expect(seen).toBe(ac.signal);
  });

  it('supplies a signal even when the caller passes none', async () => {
    // Negative case: the work must never receive `undefined` where it expects a signal.
    let seen: AbortSignal | undefined;

    await PASS_THROUGH_BREAKER.execute(async (signal) => {
      seen = signal;
      return 'ok';
    });

    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen?.aborted).toBe(false);
  });

  it('propagates a failure untouched — it guards nothing by design', async () => {
    const boom = Object.assign(new Error('brownout'), { status: 503 });

    await expect(
      PASS_THROUGH_BREAKER.execute(async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
  });
});
