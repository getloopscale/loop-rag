/**
 * The jobs that index documents, and the order in which the workers take them (#422).
 *
 * Workspaces take turns. Each job gets the turn after the last one of its workspace, and never one
 * that has already passed, so the 2,000th file of an import waits behind the first page of anyone
 * else. The turn is the priority of the job, which is the order pg-boss reads the queue in.
 *
 * What a person waits for goes ahead of the imports. A workspace has a few places there. What is
 * over them takes its turn among the imports, so nobody can hold the imports back.
 */
import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';

import type { TransactionSql } from '../store/documents-store.js';

import { INGEST_SEND_OPTIONS, JOB_NAMES, SCAN_EXPIRES_IN_SECONDS } from './queue.js';

/** `edit`: a person waits for it. `import`: one of many files. `scan`: its file needs OCR first. */
export type IngestLane = 'edit' | 'import' | 'scan';

/** Set by the server on a document whose file the worker still has to read. */
export const WAITING_FILE = 'waiting_file';

/** A file that needs OCR goes to the queue of the scans, whoever sent it. */
export const laneFor = (metadata: Readonly<Record<string, unknown>>, lane: IngestLane): IngestLane =>
  metadata[WAITING_FILE] === true ? 'scan' : lane === 'scan' ? 'import' : lane;

export const queueNameOf = (lane: IngestLane): string =>
  lane === 'scan' ? JOB_NAMES.INGEST_SCAN : JOB_NAMES.INGEST_DOCUMENT;

export interface IngestJobData {
  readonly doc_id: string;
  readonly workspace_id: string;
  readonly lane?: IngestLane;
  readonly turn?: number;
  /** How many times the document was found with no live job. */
  readonly recovery?: number;
  /** How many times a failure of the provider or of the network was waited out. */
  readonly retry?: number;
}

/** The turns a workspace may have ahead of the one being served in the lane of the edits. */
const EDIT_PLACES = 20;
const MAX_TURN = 1_000_000_000;

/** Every edit comes before every import. A job of the previous release has priority 0, between them. */
const priorityOf = (lane: IngestLane, turn: number): number => (lane === 'edit' ? MAX_TURN : 0) - turn;

/** The next turn of a workspace, or nothing when it already waits for as many as the lane allows. */
async function takeTurn(db: TransactionSql, lane: IngestLane, workspaceId: string): Promise<number | undefined> {
  const { rows } = await db.executeSql(
    `INSERT INTO ingest_turns AS own (key, turn)
     SELECT $1, coalesce((SELECT turn FROM ingest_turns WHERE key = $2), 0) + 1
     ON CONFLICT (key) DO UPDATE SET turn = greatest(own.turn + 1, EXCLUDED.turn)
      WHERE own.turn + 1 < EXCLUDED.turn + $3::int
     RETURNING turn`,
    [`${lane}:${workspaceId}`, lane, lane === 'edit' ? EDIT_PLACES : MAX_TURN],
  );
  return (rows[0] as { turn: number } | undefined)?.turn;
}

/** Records that the workers got to the turn of a job. A workspace that arrives now starts from here. */
export async function reachTurn(pool: Pick<Pool, 'query'>, { lane, turn }: IngestJobData): Promise<void> {
  if (lane === undefined || turn === undefined) return;
  await pool.query(
    `INSERT INTO ingest_turns AS served (key, turn) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET turn = EXCLUDED.turn WHERE served.turn < EXCLUDED.turn`,
    [lane, turn],
  );
}

export interface SendIngestJobOptions extends Pick<IngestJobData, 'recovery' | 'retry'> {
  readonly lane: IngestLane;
  /** Sends the job in the transaction of the caller. */
  readonly db?: TransactionSql | undefined;
  readonly startAfterSeconds?: number;
}

/** Sends the job of a document and returns its id. */
export async function sendIngestJob(
  queue: Pick<PgBoss, 'send' | 'getDb'>,
  workspaceId: string,
  documentId: string,
  { lane: wanted, db, startAfterSeconds, recovery, retry }: SendIngestJobOptions,
): Promise<string | null> {
  const connection = db ?? (queue.getDb());
  let lane = wanted;
  let turn = await takeTurn(connection, lane, workspaceId);
  if (turn === undefined) {
    lane = 'import';
    turn = await takeTurn(connection, lane, workspaceId);
  }
  const data: IngestJobData = {
    doc_id: documentId,
    workspace_id: workspaceId,
    lane,
    ...(turn === undefined ? {} : { turn }),
    ...(recovery === undefined ? {} : { recovery }),
    ...(retry === undefined ? {} : { retry }),
  };
  const jobId = await queue.send(queueNameOf(lane), data, {
    ...INGEST_SEND_OPTIONS,
    ...(lane === 'scan' ? { expireInSeconds: SCAN_EXPIRES_IN_SECONDS } : {}),
    priority: priorityOf(lane, turn ?? 0),
    ...(db === undefined ? {} : { db: db }),
    ...(startAfterSeconds === undefined ? {} : { startAfter: startAfterSeconds }),
  });
  return jobId === '' ? null : jobId;
}

/** How many documents a worker indexes at once. A typo stops it at the start. */
export function parseIngestConcurrency(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 4;
  const concurrency = Number(raw);
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`[worker] invalid LOOPRAG_INGEST_CONCURRENCY='${raw}': must be a positive integer. Default is 4.`);
  }
  return concurrency;
}
