/**
 * #82 — a minimal FIFO counting semaphore that bounds concurrent ffmpeg frame-sampling
 * subprocesses process-wide.
 *
 * Per-request cost is already bounded (`maxFrames`, the `maxDimension` resolution cap, and
 * a SIGKILL timeout — see `ffmpeg-frame-sampler.ts`), but nothing bounded the GLOBAL fan-out:
 * N concurrent video uploads spawned N concurrent ffmpeg processes and could saturate the
 * worker host's CPU/memory. This gate caps the number of in-flight ffmpeg spawns at
 * `permits`; the surplus waits (FIFO) until a permit frees. Stdlib-only, zero dependency.
 */
export interface Semaphore {
  /** Acquire a permit, resolving once one is free. Returns an idempotent release fn. */
  acquire(): Promise<() => void>;
  /** Permits currently available — observability + deterministic tests. */
  readonly available: number;
}

/**
 * A FIFO counting semaphore with `permits` slots (floored at 1). A released permit is handed
 * directly to the next FIFO waiter (never bounces through the pool), so ordering is fair and
 * no wake-up is lost. Each `acquire()` returns a distinct, idempotent release — calling it
 * twice cannot over-count the pool (a `finally { release() }` that also runs on a throw is safe).
 */
export function createSemaphore(permits: number): Semaphore {
  let available = Math.max(1, Math.floor(permits));
  const waiters: (() => void)[] = [];

  function releaseOne(): void {
    const next = waiters.shift();
    if (next !== undefined) next(); // hand the permit straight to the next FIFO waiter
    else available++; // no waiter → return it to the pool
  }

  function guardedRelease(): () => void {
    let released = false;
    return () => {
      if (released) return; // idempotent — double release is a no-op
      released = true;
      releaseOne();
    };
  }

  return {
    acquire(): Promise<() => void> {
      if (available > 0) {
        available--;
        return Promise.resolve(guardedRelease());
      }
      return new Promise<() => void>((resolve) => {
        waiters.push(() => resolve(guardedRelease()));
      });
    },
    get available(): number {
      return available;
    },
  };
}
