/**
 * Puts back to work the documents that no job will finish (#347): the worker that had one died, or
 * the queue refused the job after the document was saved. It spans every workspace, so only the
 * worker runs it, as the purge of the trash.
 */
import type { DocumentFailure } from 'looprag-contract/document';
import { classifyExternalFailure } from 'looprag-core/resilience';
import type { Pool, PoolClient } from 'pg';
import type PgBoss from 'pg-boss';

import { isConnectionLost, pgErrorCode } from '../persistence/pg-errors.js';
import type { TransactionSql } from '../store/documents-store.js';

import { laneFor, sendIngestJob, WAITING_FILE, type IngestJobData, type SendIngestJobOptions } from './ingest-jobs.js';
import { JOB_NAMES } from './queue.js';

/** How long after its last sign a worker counts as dead. */
const LEASE_SECONDS = 60;
const LEASE_RENEWAL_MS = 15_000;
/** A save stores the document first and sends the job after it. */
const ENQUEUE_GRACE_SECONDS = 60;
/** A document that ends the process of the worker must not do it for ever. */
const MAX_RECOVERIES = 3;
/** The waits after a failure that is likely to pass. About 50 minutes in all. */
const RETRY_DELAYS_SECONDS = [15, 60, 300, 900, 1800];
const BATCH = 100;
const DEFAULT_INTERVAL_MS = 15_000;

const uuidOrNull = (expression: string): string =>
  `CASE WHEN pg_input_is_valid(${expression}, 'uuid') THEN (${expression})::uuid END`;

const INGEST_QUEUES = `'${JOB_NAMES.INGEST_DOCUMENT}', '${JOB_NAMES.INGEST_SCAN}'`;

/** The releases before 0.0.0-rc.103 wrote the id in `metadata` alone (#343). */
const JOB_IDS = [uuidOrNull('d.ingest_job_id'), uuidOrNull(`d.metadata->>'job_id'`)];

/**
 * Whether a job of the document `d` waits in the queue, or is with a worker that is alive. A worker of
 * a release without the lease has until the job expires, once it has marked the document. A document
 * still `pending` under an active job was lost before its worker could mark it.
 */
export const HAS_LIVE_JOB_SQL = `(${JOB_IDS.map(
  (jobId) => `EXISTS (
    SELECT 1 FROM pgboss.job j
     WHERE j.name IN (${INGEST_QUEUES}) AND j.id = ${jobId}
       AND (j.state < 'active' OR (j.state = 'active' AND now() <
             CASE WHEN d.ingest_lease_until IS NULL AND d.status <> 'pending' THEN j.started_on + j.expire_in
                  ELSE greatest(d.ingest_lease_until, j.started_on + interval '${String(LEASE_SECONDS)} seconds') END)))`,
).join(' OR ')})`;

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

const WORKER_STOPPED: DocumentFailure = {
  code: 'worker_stopped',
  message: `The worker stopped ${String(MAX_RECOVERIES + 1)} times while it indexed this document. It may be too large.`,
};

type IngestQueue = Pick<PgBoss, 'send' | 'getDb'>;

/** Sends a new job for a document whose row the transaction holds, and makes that job its owner. */
async function sendAgain(
  client: PoolClient,
  queue: IngestQueue,
  workspaceId: string,
  documentId: string,
  options: Omit<SendIngestJobOptions, 'db'>,
): Promise<void> {
  const db: TransactionSql = { executeSql: (text, values) => client.query<Record<string, unknown>>(text, values) };
  // The file may have been read before the job stopped.
  const { rows } = await client.query<{ metadata: Record<string, unknown> }>(
    `SELECT jsonb_build_object('${WAITING_FILE}', metadata->'${WAITING_FILE}') AS metadata FROM documents WHERE workspace_id = $1 AND id = $2`,
    [workspaceId, documentId],
  );
  const lane = laneFor(rows[0]?.metadata ?? {}, options.lane);
  const jobId = await sendIngestJob(queue, workspaceId, documentId, { ...options, lane, db });
  await client.query(
    `UPDATE documents SET status = 'pending', failure = NULL, updated_at = now(), ingest_job_id = $3,
            metadata = CASE WHEN metadata ? 'raw_content' THEN jsonb_set(metadata, '{job_id}', to_jsonb($3::text)) ELSE metadata - 'job_id' END
      WHERE workspace_id = $1 AND id = $2`,
    [workspaceId, documentId, jobId],
  );
}

async function inTransaction<T>(pool: Pick<Pool, 'connect'>, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Failures of this service that pass by themselves: its limit of calls, its open circuit, its deadline. */
const PASSING_ERRORS = new Set(['TokenBucketTimeoutError', 'BreakerOpenError', 'IngestStageDeadlineError', 'OriginalStorageError']);
/** PostgreSQL: the connection broke, the server is starting or stopping, or a transaction has to run again. */
const PASSING_SQL_STATE = /^((08|40|53)\w{3}|57P0\w)$/;

export function isPassingFailure(error: unknown): boolean {
  if (classifyExternalFailure(error) === 'retryable') return true;
  if (!(error instanceof Error)) return false;
  return PASSING_ERRORS.has(error.name) || isConnectionLost(error) || PASSING_SQL_STATE.test(pgErrorCode(error) ?? '');
}

/**
 * Sends the document again after a while. Answers false when it has waited enough times, and the
 * failure is then final.
 */
export async function retryIngestLater(
  pool: Pick<Pool, 'connect'>,
  queue: IngestQueue,
  job: { readonly id: string; readonly data: IngestJobData },
): Promise<boolean> {
  const { retry = 0 } = job.data;
  const startAfterSeconds = RETRY_DELAYS_SECONDS[retry];
  if (startAfterSeconds === undefined) return false;
  await sendIngestAgain(pool, queue, job, { startAfterSeconds, retry: retry + 1 });
  return true;
}

/** Sends the document of a job again after a while, unless a save or a delete took it from the job. */
export async function sendIngestAgain(
  pool: Pick<Pool, 'connect'>,
  queue: IngestQueue,
  job: { readonly id: string; readonly data: IngestJobData },
  { startAfterSeconds, retry }: { readonly startAfterSeconds: number; readonly retry: number | undefined },
): Promise<void> {
  const { doc_id: documentId, workspace_id: workspaceId, lane = 'import', recovery } = job.data;
  await inTransaction(pool, async (client) => {
    const { rowCount } = await client.query(
      `SELECT 1 FROM documents WHERE workspace_id = $1 AND id = $2 AND status IN ('pending', 'processing')
          AND CASE WHEN metadata ? 'raw_content' THEN metadata->>'job_id' ELSE coalesce(metadata->>'job_id', ingest_job_id) END = $3
          FOR UPDATE`,
      [workspaceId, documentId, job.id],
    );
    if (rowCount === 0) return;
    await sendAgain(client, queue, workspaceId, documentId, {
      lane,
      startAfterSeconds,
      ...(retry === undefined ? {} : { retry }),
      ...(recovery === undefined ? {} : { recovery }),
    });
  });
}

export interface IngestRecoveryResult {
  readonly requeued: string[];
  readonly failed: string[];
}

export function recoverStuckDocuments(
  pool: Pick<Pool, 'connect'>,
  queue: IngestQueue,
): Promise<IngestRecoveryResult> {
  return inTransaction(pool, async (client) => {
    const result: IngestRecoveryResult = { requeued: [], failed: [] };
    // One worker at a time is enough.
    const lock = await client.query<{ taken: boolean }>(
      `SELECT pg_try_advisory_xact_lock(hashtextextended('looprag:ingest-recovery', 0)) AS taken`,
    );
    if (lock.rows[0]?.taken !== true) return result;
    const { rows } = await client.query<{ id: string; workspace_id: string; job: IngestJobData | null }>(
      `SELECT d.id, d.workspace_id,
              (SELECT j.data FROM pgboss.job j
                WHERE j.name IN (${INGEST_QUEUES}) AND j.id IN (${JOB_IDS.join(', ')})
                ORDER BY j.created_on DESC LIMIT 1) AS job
         FROM documents d
        WHERE d.status IN ('pending', 'processing') AND d.deleted_at IS NULL
          AND d.updated_at < now() - make_interval(secs => $1)
          AND NOT ${HAS_LIVE_JOB_SQL}
        ORDER BY d.updated_at
        LIMIT $2 FOR UPDATE OF d SKIP LOCKED`,
      [ENQUEUE_GRACE_SECONDS, BATCH],
    );
    for (const { id, workspace_id: workspaceId, job } of rows) {
      const { recovery = 0, lane = 'import' } = job ?? {};
      if (recovery >= MAX_RECOVERIES) {
        await client.query(
          `UPDATE documents SET status = 'failed', updated_at = now(), failure = $3
            WHERE workspace_id = $1 AND id = $2`,
          [workspaceId, id, JSON.stringify(WORKER_STOPPED)],
        );
        result.failed.push(id);
        continue;
      }
      await sendAgain(client, queue, workspaceId, id, { lane, recovery: recovery + 1 });
      result.requeued.push(id);
    }
    return result;
  });
}

export function startIngestRecovery(options: {
  readonly pool: Pick<Pool, 'connect'>;
  readonly queue: IngestQueue;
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
