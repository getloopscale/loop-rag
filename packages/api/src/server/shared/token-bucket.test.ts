import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTokenBucket } from './token-bucket.js';

/**
 * Contract for createTokenBucket (locked per SEPA pre-RED iteration 5):
 *   createTokenBucket({ratePerMinute, burst}): { consume(key: string, n: number): Promise<void> }
 *
 * Factory owns internal Map<key, {tokens, lastRefill}> per ADR D5 — `consume`
 * takes a key (e.g., "openai:text-embedding-3-small") so multiple
 * (provider, model) tuples share one factory + share the SAME per-key
 * ratePerMinute + burst ceilings.
 *
 * Sleep formula per ADR D5: when bucket has deficit, consume awaits
 * Math.ceil(deficit * 60_000 / ratePerMinute) ms before returning.
 */
describe('createTokenBucket', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('consume returns immediately when tokens available (no sleep)', async () => {
    const bucket = createTokenBucket({ ratePerMinute: 60, burst: 10 });
    const start = Date.now();
    await bucket.consume('openai:text-embedding-3-small', 5);
    expect(Date.now() - start).toBe(0);
  });

  it('consume sleeps when budget exhausted, resolves after sleep formula ms', async () => {
    // ratePerMinute=60 → 1 tok/sec; burst=2 → after 2 consume, next consume(2)
    // needs deficit=2 → sleepMs = ceil(2 * 60_000 / 60) = 2000ms
    const bucket = createTokenBucket({ ratePerMinute: 60, burst: 2 });
    const key = 'openai:text-embedding-3-small';
    await bucket.consume(key, 2); // drains burst
    const pending = bucket.consume(key, 2); // requires deficit=2 → sleep 2000ms

    // F-tests-7 absorbed: Promise.race + microtask flush is deterministic
    // under vitest 4. Previously a `void pending.then(() => resolved=true)`
    // pattern relied on the resolved flag flipping between
    // advanceTimersByTimeAsync ticks, which is microtask-timing dependent.
    await vi.advanceTimersByTimeAsync(1999);
    await Promise.resolve(); // drain any queued microtasks
    const winnerBefore = await Promise.race([
      pending,
      Promise.resolve('not-yet'),
    ]);
    expect(winnerBefore).toBe('not-yet');

    await vi.advanceTimersByTimeAsync(1);
    await pending; // must resolve now without hanging
  });

  it('refill at ratePerMinute rate is correct (continuous accumulation)', async () => {
    // ratePerMinute=60 → 1 token per 1000ms. Start with burst=2 drained;
    // after 3000ms idle, bucket should have 3 tokens BUT capped at burst=2.
    // So consume(2) returns immediately; consume(3) needs deficit=1 → sleep 1000ms.
    const bucket = createTokenBucket({ ratePerMinute: 60, burst: 2 });
    const key = 'openai:text-embedding-3-small';
    await bucket.consume(key, 2); // drains burst
    await vi.advanceTimersByTimeAsync(3000); // 3 sec idle → refill caps at 2

    const start = Date.now();
    await bucket.consume(key, 2);
    expect(Date.now() - start).toBe(0); // immediate (cap-test in next assertion)
  });

  it('burst size caps max tokens (long idle does NOT accumulate beyond burst)', async () => {
    // burst=3 → after very long idle (60_000ms = 60 tokens generated at
    // ratePerMinute=60), bucket still caps at 3 tokens. Next consume(4)
    // needs deficit=1 → sleep ceil(1 * 60_000 / 60) = 1000ms.
    const bucket = createTokenBucket({ ratePerMinute: 60, burst: 3 });
    const key = 'openai:text-embedding-3-small';
    await bucket.consume(key, 3); // drains burst
    await vi.advanceTimersByTimeAsync(60_000); // 60s idle would generate 60 tok unbounded

    const pending = bucket.consume(key, 4); // bucket capped at 3; needs deficit=1 → sleep 1000ms

    // F-tests-7 absorbed: Promise.race deterministic pattern.
    await vi.advanceTimersByTimeAsync(999);
    await Promise.resolve();
    const winnerBefore = await Promise.race([
      pending,
      Promise.resolve('not-yet'),
    ]);
    expect(winnerBefore).toBe('not-yet');
    await vi.advanceTimersByTimeAsync(1);
    await pending;
  });

  it('multiple keys have independent buckets (draining one does not affect another)', async () => {
    const bucket = createTokenBucket({ ratePerMinute: 60, burst: 2 });
    const keyA = 'openai:text-embedding-3-small';
    const keyB = 'openai:text-embedding-3-large';

    await bucket.consume(keyA, 2); // drain keyA's bucket

    // keyB should still have its full burst=2 → consume(2) returns immediately
    const start = Date.now();
    await bucket.consume(keyB, 2);
    expect(Date.now() - start).toBe(0);
  });
});
