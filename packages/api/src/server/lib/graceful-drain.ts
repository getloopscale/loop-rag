/**
 * Sequenced SIGTERM/SIGINT drain helper. In-tree replacement for the
 * @ladjs/graceful external dep per ADR D2 v1.2 swap + Unbreakable Rule 9
 * exception (c) — the abstraction is thinner than the dep cost.
 *
 * Generic: caller declares an ordered list of drainable closures + a
 * timeout. On SIGTERM/SIGINT, drainables are awaited in declared order;
 * timeout fires `processRef.exit(1)` if drain does not complete in time.
 * Second signal during in-flight drain is idempotent no-op.
 *
 * Drain ORDER is the caller's responsibility — for T4.1 worker the
 * required ordering is `[() => boss.stop(), () => pool.end()]` (boss
 * BEFORE pool — in-flight jobs would lose Postgres connection otherwise).
 *
 * @see ADR D2 v1.2 swap (in-tree graceful-drain replaces @ladjs/graceful)
 * @see Unbreakable Rule 9 exception (c)
 */

export interface DrainLogger {
  info: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
}

export interface SetupGracefulDrainOptions {
  drainables: (() => Promise<void>)[];
  timeoutMs: number;
  logger: DrainLogger;
  processRef?: NodeJS.Process;
}

export function setupGracefulDrain(opts: SetupGracefulDrainOptions): void {
  const proc = opts.processRef ?? process;
  let draining = false;

  const drain = async (signal: string): Promise<void> => {
    if (draining) return;
    draining = true;
    opts.logger.info({ signal }, 'graceful drain start');

    const timer = setTimeout(() => {
      opts.logger.error({ timeoutMs: opts.timeoutMs }, 'graceful drain timeout exceeded');
      proc.exit(1);
    }, opts.timeoutMs);

    try {
      for (const fn of opts.drainables) {
        await fn();
      }
      clearTimeout(timer);
      opts.logger.info({}, 'graceful drain complete');
      proc.exit(0);
    } catch (err) {
      clearTimeout(timer);
      opts.logger.error({ err }, 'graceful drain failed');
      // F-pipe-12 fix: reset draining flag so a follow-up signal can
      // attempt a fresh drain rather than silently no-op. In production
      // proc.exit(1) terminates the process, but in test/fake-process
      // contexts the guard would otherwise be sticky forever.
      draining = false;
      proc.exit(1);
    }
  };

  proc.once('SIGTERM', () => {
    void drain('SIGTERM');
  });
  proc.once('SIGINT', () => {
    void drain('SIGINT');
  });
}
