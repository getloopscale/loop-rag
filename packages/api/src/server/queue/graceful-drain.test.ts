/**
 * Unit tests for setupGracefulDrain (T2.6 / v1.2 in-tree replacement of
 * @ladjs/graceful per ADR D2 + Rule 9 exception (c)). 5 RED tests verbatim
 * per plan TDD section.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setupGracefulDrain } from './graceful-drain.js';
import type { DrainLogger } from './graceful-drain.js';

interface FakeProcess {
  once: ReturnType<typeof vi.fn>;
  exit: ReturnType<typeof vi.fn>;
  handlers: Record<string, () => void | Promise<void>>;
  fire: (signal: string) => Promise<void>;
}

function makeFakeProcess(): FakeProcess {
  const handlers: Record<string, () => void | Promise<void>> = {};
  const once = vi.fn((event: string, handler: () => void | Promise<void>) => {
    handlers[event] = handler;
  });
  const exit = vi.fn();
  return {
    once,
    exit,
    handlers,
    async fire(signal: string) {
      const h = handlers[signal];
      if (h === undefined) throw new Error(`no handler for ${signal}`);
      await h();
    },
  };
}

function makeLogger(): DrainLogger {
  return {
    info: vi.fn<(obj: object, msg: string) => void>(),
    error: vi.fn<(obj: object, msg: string) => void>(),
  };
}

describe('setupGracefulDrain', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('traps SIGTERM and invokes drainables in declared order', async () => {
    const proc = makeFakeProcess();
    const log = makeLogger();
    const order: string[] = [];
    setupGracefulDrain({
      drainables: [
        async () => {
          order.push('first');
        },
        async () => {
          order.push('second');
        },
      ],
      timeoutMs: 30_000,
      logger: log,
      processRef: proc as unknown as NodeJS.Process,
    });
    expect(proc.once).toHaveBeenCalledWith('SIGTERM', expect.any(Function));

    await proc.fire('SIGTERM');
    expect(order).toEqual(['first', 'second']);
    expect(proc.exit).toHaveBeenCalledWith(0);
  });

  it('traps SIGINT independently from SIGTERM', async () => {
    const proc = makeFakeProcess();
    const log = makeLogger();
    let called = 0;
    setupGracefulDrain({
      drainables: [
        async () => {
          called += 1;
        },
      ],
      timeoutMs: 30_000,
      logger: log,
      processRef: proc as unknown as NodeJS.Process,
    });
    expect(proc.once).toHaveBeenCalledWith('SIGINT', expect.any(Function));

    await proc.fire('SIGINT');
    expect(called).toBe(1);
    expect(proc.exit).toHaveBeenCalledWith(0);
  });

  it('timeout forces exit(1) when drainable hangs (vi.useFakeTimers)', async () => {
    const proc = makeFakeProcess();
    const log = makeLogger();
    setupGracefulDrain({
      drainables: [
        () => new Promise<void>(() => {
          /* never resolves */
        }),
      ],
      timeoutMs: 5_000,
      logger: log,
      processRef: proc as unknown as NodeJS.Process,
    });

    // fire but do NOT await — we need to control time
    void proc.fire('SIGTERM');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(proc.exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(proc.exit).toHaveBeenCalledWith(1);
    expect(log.error).toHaveBeenCalled();
  });

  it('drainable throw propagates to exit(1) and logs error', async () => {
    const proc = makeFakeProcess();
    const log = makeLogger();
    const boom = new Error('drainable blew up');
    setupGracefulDrain({
      drainables: [
        async () => {
          throw boom;
        },
      ],
      timeoutMs: 30_000,
      logger: log,
      processRef: proc as unknown as NodeJS.Process,
    });

    await proc.fire('SIGTERM');
    expect(proc.exit).toHaveBeenCalledWith(1);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: boom }),
      expect.any(String),
    );
  });

  it('duplicate signal during drain is idempotent (2nd SIGTERM no-op)', async () => {
    const proc = makeFakeProcess();
    const log = makeLogger();
    let invocations = 0;
    let resolveDrain: () => void = () => {};
    setupGracefulDrain({
      drainables: [
        () =>
          new Promise<void>((resolve) => {
            invocations += 1;
            resolveDrain = resolve;
          }),
      ],
      timeoutMs: 30_000,
      logger: log,
      processRef: proc as unknown as NodeJS.Process,
    });

    // first SIGTERM starts the drain
    void proc.fire('SIGTERM');
    await Promise.resolve();
    expect(invocations).toBe(1);

    // second SIGTERM during in-flight drain: should be a no-op (idempotent)
    // we manually re-invoke the same registered handler
    await proc.fire('SIGTERM');
    expect(invocations).toBe(1); // NOT 2

    // complete the drain to clean up
    resolveDrain();
  });
});
