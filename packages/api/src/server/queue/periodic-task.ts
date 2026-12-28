/** Something the worker does now and then, across every workspace. */
export interface PeriodicTask {
  readonly name: string;
  readonly everyMs: number;
  /** Returns what to log, or null when there was nothing to do. A failure waits for the next run. */
  readonly run: (stopped: () => boolean) => Promise<string | null>;
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
}

/** Runs it at once and then on every interval, never twice at the same time. */
export function startPeriodicTask({ name, everyMs, run, info, warn }: PeriodicTask): { readonly stop: () => void } {
  let running = false;
  let stopped = false;
  const once = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const done = await run(() => stopped);
      if (done !== null) info(`${name}: ${done}`);
    } catch (error) {
      warn(`${name}: failed, and runs again later: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      running = false;
    }
  };
  void once();
  const timer = setInterval(() => void once(), everyMs);
  timer.unref();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
