import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startPeriodicTask } from './periodic-task.js';

describe('startPeriodicTask', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const task = (run: (stopped: () => boolean) => Promise<string | null>) => ({
    name: 'sweep', everyMs: 1000, run, info: vi.fn(), warn: vi.fn(),
  });

  it('runs at once and on every interval, and logs only what was done', async () => {
    const run = vi.fn().mockResolvedValueOnce('3 files removed').mockResolvedValue(null);
    const options = task(run);
    startPeriodicTask(options);

    await vi.advanceTimersByTimeAsync(2000);

    expect(run).toHaveBeenCalledTimes(3);
    expect(options.info.mock.calls).toEqual([['sweep: 3 files removed']]);
  });

  it('waits for a run that takes longer than the interval', async () => {
    let finish = (_: null): void => undefined;
    const run = vi.fn(() => new Promise<null>((resolve) => { finish = resolve; }));
    startPeriodicTask(task(run));

    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);
    finish(null);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('goes on after a failure, and not after it was stopped', async () => {
    const run = vi.fn((_: () => boolean) => Promise.reject<null>(new Error('no connection')));
    const options = task(run);
    const { stop } = startPeriodicTask(options);

    await vi.advanceTimersByTimeAsync(1000);
    expect(options.warn).toHaveBeenCalledTimes(2);
    expect(options.warn.mock.calls[0]![0]).toContain('no connection');
    stop();
    await vi.advanceTimersByTimeAsync(5000);

    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[0]![0]()).toBe(true);
  });
});
