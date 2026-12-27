/**
 * Removes for good what has been in the trash for `TRASH_DAYS` (#345). It spans every workspace, so
 * only the worker runs it: `rag_worker` is the one role the policies let cross them.
 */
import type { Pool } from 'pg';

import { TRASH_DAYS } from '../store/trash.js';

/** The passages and embeddings go with a document, so few of them make a long transaction. */
const BATCH = 100;
const DEFAULT_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Several workers may run it at once: each takes rows the others do not hold.
 *
 * It waits for the disk, unlike the rest of the worker: what follows removes files from outside the
 * database, and a crash must not bring back a document without its file.
 */
export async function purgeExpiredTrash(pool: Pick<Pool, 'query'>, stopped: () => boolean = () => false): Promise<number> {
  let removed = 0;
  for (const table of ['documents', 'collections']) {
    // The documents of a collection go first, in batches. An empty collection then goes at once.
    const empty = table === 'documents' ? '' : 'AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.collection_id = t.id)';
    for (let batch = BATCH; batch === BATCH && !stopped(); ) {
      const { rowCount } = await pool.query(
        `DELETE FROM ${table} WHERE id = ANY (ARRAY(
           SELECT t.id FROM ${table} t
            WHERE t.deleted_at < now() - make_interval(days => $1) ${empty}
            LIMIT $2 FOR UPDATE SKIP LOCKED))
         RETURNING set_config('synchronous_commit', 'on', true)`,
        [TRASH_DAYS, BATCH],
      );
      batch = rowCount ?? 0;
      removed += batch;
    }
  }
  return removed;
}

export function startTrashPurge(options: {
  readonly pool: Pick<Pool, 'query'>;
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
  readonly intervalMs?: number;
}): { readonly stop: () => void } {
  let running = false;
  let stopped = false;
  const purge = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const removed = await purgeExpiredTrash(options.pool, () => stopped);
      if (removed > 0) options.info(`trash: ${String(removed)} expired items removed`);
    } catch (error) {
      // The next run finds the same rows.
      options.warn(`trash: could not remove the expired items: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      running = false;
    }
  };
  void purge();
  const timer = setInterval(() => void purge(), options.intervalMs ?? DEFAULT_INTERVAL_MS);
  timer.unref();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
