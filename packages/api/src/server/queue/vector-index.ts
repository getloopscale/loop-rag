/**
 * Puts the passages of large workspaces in the vector index (#217). The search ranks the others one
 * by one, and does the same with the passages that are not in it yet, so none is missing meanwhile.
 *
 * It spans every workspace, so only the worker runs it. Several workers may run it at once: each
 * takes rows the others do not hold.
 */
import { EXACT_SCOPE_MAX_CHUNKS } from 'looprag-core/retrievers';
import type { Pool } from 'pg';

/** An insert in the index takes milliseconds, and the rows stay locked until the batch ends. */
const BATCH = 500;
const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;

export interface IndexVectorsOptions {
  /** A workspace goes to the index when it has more passages than this outside it. */
  readonly above?: number;
  readonly stopped?: () => boolean;
}

/** Returns how many passages went to the index. */
export async function indexLargeWorkspaces(
  pool: Pick<Pool, 'query'>,
  { above = EXACT_SCOPE_MAX_CHUNKS, stopped = () => false }: IndexVectorsOptions = {},
): Promise<number> {
  const { rows: large } = await pool.query<{ workspace_id: string }>(
    `SELECT workspace_id FROM passage_vectors WHERE NOT in_index GROUP BY workspace_id HAVING count(*) > $1`,
    [above],
  );
  let indexed = 0;
  for (const { workspace_id: workspaceId } of large) {
    for (let batch = BATCH; batch === BATCH && !stopped(); ) {
      const { rowCount } = await pool.query(
        `UPDATE passage_vectors v SET in_index = true
           FROM (SELECT chunk_id, provider, model FROM passage_vectors
                  WHERE workspace_id = $1 AND NOT in_index
                  LIMIT $2 FOR UPDATE SKIP LOCKED) next
          WHERE v.workspace_id = $1 AND v.chunk_id = next.chunk_id
            AND v.provider = next.provider AND v.model = next.model`,
        [workspaceId, BATCH],
      );
      batch = rowCount ?? 0;
      indexed += batch;
    }
  }
  return indexed;
}

export function startVectorIndexing(options: {
  readonly pool: Pick<Pool, 'query'>;
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
  readonly intervalMs?: number;
}): { readonly stop: () => void } {
  let running = false;
  let stopped = false;
  const index = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const indexed = await indexLargeWorkspaces(options.pool, { stopped: () => stopped });
      if (indexed > 0) options.info(`vector index: ${String(indexed)} passages added`);
    } catch (error) {
      // The next run finds the same rows, and the search ranks them one by one until then.
      options.warn(`vector index: could not add passages: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      running = false;
    }
  };
  void index();
  const timer = setInterval(() => void index(), options.intervalMs ?? DEFAULT_INTERVAL_MS);
  timer.unref();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
