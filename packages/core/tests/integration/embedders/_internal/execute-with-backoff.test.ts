import { afterEach, describe, expect, it, vi } from 'vitest';

import { executeWithBackoff } from '../../../../src/domain/embedders/_internal/execute-with-backoff.js';
import { EmbedderError } from '../../../../src/domain/embedders/types.js';

/** Stubs setTimeout to invoke its callback synchronously and records the
 * declared delay. Avoids real timers AND avoids Vitest fake-timer scheduler
 * race conditions when the awaited promise resolves on the next microtask
 * after a timer fires. */
function stubSyncTimers(): number[] {
  const sleeps: number[] = [];
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
    cb: () => void,
    ms?: number,
  ) => {
    sleeps.push(ms ?? 0);
    cb();
    return 0 as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout);
  return sleeps;
}

describe('executeWithBackoff (T1.2)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns immediately when fn succeeds on first try', async () => {
    const fn = vi.fn(async () => 'ok');
    const result = await executeWithBackoff(fn);
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('throws after maxRetries when fn always throws (non-abort)', async () => {
    stubSyncTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const fn = vi.fn(async () => {
      throw new Error('boom');
    });
    await expect(
      executeWithBackoff(fn, {
        maxRetries: 3,
        initialBackoff: 100,
        maxBackoff: 1000,
      }),
    ).rejects.toThrow('boom');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('doubles backoff then caps at maxBackoff', async () => {
    // Pin jitter so sleepFor === backoff for deterministic delay assertions.
    vi.spyOn(Math, 'random').mockReturnValue(1);
    const sleeps = stubSyncTimers();
    const fn = vi.fn(async () => {
      throw new Error('transient');
    });

    await expect(
      executeWithBackoff(fn, {
        maxRetries: 5,
        initialBackoff: 100,
        maxBackoff: 250,
      }),
    ).rejects.toThrow('transient');
    expect(fn).toHaveBeenCalledTimes(5);
    // 5 attempts → 4 retry sleeps in between: 100, 200, 250 (cap), 250 (cap).
    expect(sleeps).toEqual([100, 200, 250, 250]);
  });

  it('applies jitter via Math.random (called once per retry sleep)', async () => {
    stubSyncTimers();
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const fn = vi.fn(async () => {
      throw new Error('flaky');
    });

    await expect(
      executeWithBackoff(fn, {
        maxRetries: 3,
        initialBackoff: 100,
        maxBackoff: 1000,
      }),
    ).rejects.toThrow('flaky');

    // 3 attempts → 2 retry sleeps → 2 Math.random calls.
    expect(randomSpy).toHaveBeenCalledTimes(2);
  });

  it('EC-4: propagates AbortError without retry (fn called exactly once)', async () => {
    const abortErr = new Error('canceled by caller');
    abortErr.name = 'AbortError';

    const fn = vi.fn(async () => {
      throw abortErr;
    });

    await expect(
      executeWithBackoff(fn, {
        maxRetries: 5,
        initialBackoff: 100,
        maxBackoff: 1000,
      }),
    ).rejects.toBe(abortErr);

    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('rejects maxRetries=0 with EmbedderError', async () => {
    const fn = vi.fn(async () => 'unused');
    await expect(
      executeWithBackoff(fn, { maxRetries: 0 }),
    ).rejects.toBeInstanceOf(EmbedderError);
    expect(fn).not.toHaveBeenCalled();
  });

  it('succeeds on retry when fn eventually returns', async () => {
    stubSyncTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    let count = 0;
    const fn = vi.fn(async () => {
      count++;
      if (count < 3) throw new Error('transient');
      return 'recovered';
    });

    await expect(
      executeWithBackoff(fn, {
        maxRetries: 5,
        initialBackoff: 100,
        maxBackoff: 1000,
      }),
    ).resolves.toBe('recovered');
    expect(fn).toHaveBeenCalledTimes(3);
  });
});
