/**
 * Puts back to work the documents that no job will finish (#347): the worker that had one died, or
 * the queue refused the job after the document was saved. It spans every workspace, so only the
 * worker runs it, as the purge of the trash.
 */
import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';

import type { TransactionSql } from '../store/documents-store.js';

import { INGEST_SEND_OPTIONS, JOB_NAMES } from './queue.js';

/** How long after its last sign a worker counts as dead. */
const LEASE_SECONDS = 60;
const LEASE_RENEWAL_MS = 15_000;
/** A save stores the document first and sends the job after it. */
const ENQUEUE_GRACE_SECONDS = 60;
/** A document that ends the process of the worker must not do it for ever. */
const MAX_RECOVERIES = 3;
const BATCH = 100;
const DEFAULT_INTERVAL_MS = 15_000;

const uuidOrNull = (expression: string): string =>
  `CASE WHEN pg_input_is_valid(${expression}, 'uuid') THEN (${expression})::uuid END`;

/** The previous release writes the id in `metadata` alone (#343). */
const JOB_IDS = [uuidOrNull('d.ingest_job_id'), uuidOrNull(`d.metadata->>'job_id'`)];

/**
 * Whether a job of the document `d` waits in the queue, or is with a worker that is alive. A worker of
 * a release without the lease has until the job expires.
 */
export const HAS_LIVE_JOB_SQL = `(${JOB_IDS.map(
  (jobId) => `EXISTS (
    SELECT 1 FROM pgboss.job j
     WHERE j.name = '${JOB_NAMES.INGEST_DOCUMENT}' AND j.id = ${jobId}
       AND (j.state < 'active' OR (j.state = 'active' AND now() <
             CASE WHEN d.ingest_lease_until IS NULL THEN j.started_on + j.expire_in
                  ELSE greatest(d.ingest_lease_until, j.started_on + interval '${String(LEASE_SECONDS)} seconds') END)))`,
).join(' OR ')})`;

/** Sends the job of a document. With `db`, in the transaction of the caller. */
export async function sendIngestJob(
  queue: Pick<PgBoss, 'send'>,
  workspaceId: string,
  documentId: string,
  options: { readonly db?: TransactionSql | undefined; readonly recovery?: number } = {},
): Promise<string | null> {
  const { db, recovery } = options;
  const jobId = await queue.send(
    JOB_NAMES.INGEST_DOCUMENT,
    { doc_id: documentId, workspace_id: workspaceId, ...(recovery === undefined ? {} : { recovery }) },
    db === undefined ? INGEST_SEND_OPTIONS : { ...INGEST_SEND_OPTIONS, db: db },
  );
  return jobId === '' ? null : jobId;
}

/** Tells the other workers that this one is alive and has the document. Call `stop` when the job ends. */
export async function holdIngestLease(
  pool: Pick<Pool, 'query'>,
  workspaceId: string,
  documentId: string,
  onError: (error: unknown) => void,
): Promise<{ readonly stop: () => void }> {
  const renew = (): Promise<unknown> =>
    pool.query(
      `UPDATE documents SET ingest_lease_until = now() + make_interval(secs => $3) WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, documentId, LEASE_SECONDS],
    );
  await renew();
  const timer = setInterval(() => void renew().catch(onError), LEASE_RENEWAL_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}

export interface IngestRecoveryResult {
  readonly requeued: string[];
  readonly failed: string[];
}

export async function recoverStuckDocuments(
  pool: Pick<Pool, 'connect'>,
  queue: Pick<PgBoss, 'send'>,
): Promise<IngestRecoveryResult> {
  const result: IngestRecoveryResult = { requeued: [], failed: [] };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // One worker at a time is enough.
    const lock = await client.query<{ taken: boolean }>(
      `SELECT pg_try_advisory_xact_lock(hashtextextended('looprag:ingest-recovery', 0)) AS taken`,
    );
    if (lock.rows[0]?.taken === true) {
      const { rows } = await client.query<{ id: string; workspace_id: string; recoveries: number }>(
        `SELECT d.id, d.workspace_id,
                coalesce((SELECT max((j.data->>'recovery')::int) FROM pgboss.job j
                           WHERE j.name = '${JOB_NAMES.INGEST_DOCUMENT}' AND j.id IN (${JOB_IDS.join(', ')})), 0) AS recoveries
           FROM documents d
          WHERE d.status IN ('pending', 'processing') AND d.deleted_at IS NULL
            AND d.updated_at < now() - make_interval(secs => $1)
            AND NOT ${HAS_LIVE_JOB_SQL}
          ORDER BY d.updated_at
          LIMIT $2 FOR UPDATE OF d SKIP LOCKED`,
        [ENQUEUE_GRACE_SECONDS, BATCH],
      );
      const db: TransactionSql = { executeSql: (text, values) => client.query<Record<string, unknown>>(text, values) };
      for (const { id, workspace_id: workspaceId, recoveries } of rows) {
        if (recoveries >= MAX_RECOVERIES) {
          await client.query(
            `UPDATE documents SET status = 'failed', updated_at = now(), errors = array_append(errors, $3)
              WHERE workspace_id = $1 AND id = $2`,
            [workspaceId, id, `the worker stopped ${String(MAX_RECOVERIES + 1)} times while it indexed this document`],
          );
          result.failed.push(id);
          continue;
        }
        const jobId = await sendIngestJob(queue, workspaceId, id, { db, recovery: recoveries + 1 });
        await client.query(
          `UPDATE documents SET status = 'pending', updated_at = now(), ingest_job_id = $3,
                  metadata = jsonb_set(metadata, '{job_id}', to_jsonb($3::text))
            WHERE workspace_id = $1 AND id = $2`,
          [workspaceId, id, jobId],
        );
        result.requeued.push(id);
      }
    }
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function startIngestRecovery(options: {
  readonly pool: Pick<Pool, 'connect'>;
  readonly queue: Pick<PgBoss, 'send'>;
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
  readonly intervalMs?: number;
}): { readonly stop: () => void } {
  let running = false;
  const recover = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const { requeued, failed } = await recoverStuckDocuments(options.pool, options.queue);
      if (requeued.length > 0) options.info(`ingest: ${String(requeued.length)} stuck documents sent again`);
      if (failed.length > 0) options.warn(`ingest: gave up on ${failed.join(', ')}`);
    } catch (error) {
      // The next run finds the same rows.
      options.warn(`ingest: could not look for stuck documents: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      running = false;
    }
  };
  void recover();
  const timer = setInterval(() => void recover(), options.intervalMs ?? DEFAULT_INTERVAL_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
