/**
 * The sign of life of the worker, which opens no port. While the event loop turns and the database
 * answers, a file is written every few seconds. A health check reads the age of the file:
 *
 *   find /tmp/looprag-worker.alive -mmin -1 | grep -q .
 *
 * A long document does not stop it, because the heartbeat does not wait for the jobs.
 */
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DEFAULT_INTERVAL_MS = 10_000;

export interface WorkerHeartbeat {
  readonly stop: () => void;
}

export function workerHeartbeatFile(env: Readonly<Record<string, string | undefined>>): string {
  const configured = env['LOOPRAG_WORKER_HEARTBEAT_FILE'];
  return configured === undefined || configured === '' ? join(tmpdir(), 'looprag-worker.alive') : configured;
}

export function startWorkerHeartbeat(options: {
  readonly file: string;
  /** Rejects when the worker cannot reach the database. */
  readonly ping: () => Promise<unknown>;
  readonly warn: (message: string) => void;
  readonly intervalMs?: number;
}): WorkerHeartbeat {
  let beating = false;
  let failing = false;

  const beat = async (): Promise<void> => {
    // A ping that hangs counts as no answer: the file ages, and no second one is sent.
    if (beating) return;
    beating = true;
    try {
      await options.ping();
      await writeFile(options.file, new Date().toISOString());
      failing = false;
    } catch (error) {
      // Once per outage. The health check is what reports how long it lasts.
      if (!failing) options.warn(`worker heartbeat stopped: ${error instanceof Error ? error.message : String(error)}`);
      failing = true;
    } finally {
      beating = false;
    }
  };

  void beat();
  const timer = setInterval(() => void beat(), options.intervalMs ?? DEFAULT_INTERVAL_MS);
  timer.unref();
  return {
    stop: () => {
      clearInterval(timer);
    },
  };
}
