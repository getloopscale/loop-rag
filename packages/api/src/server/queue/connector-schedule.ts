/** Sends the runs of the connections whose time has come, across every workspace (#378). */
import type { Pool, PoolClient } from 'pg';
import type PgBoss from 'pg-boss';

import { CONNECTOR_SYNC_SEND_OPTIONS, JOB_NAMES } from './queue.js';

const BATCH = 100;

/** Takes up to `BATCH` connections and sends their jobs in one transaction, so none is taken and not sent. */
async function sendBatch(client: PoolClient, queue: Pick<PgBoss, 'send'>): Promise<number> {
  const { rows } = await client.query<{ id: string; workspace_id: string }>(
    `UPDATE connections SET next_sync_at = now() + sync_interval_minutes * interval '1 minute'
      WHERE id IN (
        SELECT c.id FROM connections c JOIN collections ON collections.id = c.collection_id AND collections.deleted_at IS NULL
         WHERE c.next_sync_at <= now()
           AND (c.status IN ('active', 'error')
             OR (c.status = 'syncing' AND coalesce(c.sync_lease_until, c.updated_at + interval '1 hour') < now()))
         ORDER BY c.next_sync_at LIMIT ${String(BATCH)} FOR UPDATE OF c SKIP LOCKED)
      RETURNING id, workspace_id`,
  );
  const db = {
    executeSql: (text: string, values: unknown[]): Promise<{ rows: unknown[] }> =>
      client.query<Record<string, unknown>>(text, values),
  };
  for (const { id, workspace_id } of rows) {
    await queue.send(JOB_NAMES.CONNECTOR_SYNC, { connection_id: id, workspace_id }, { ...CONNECTOR_SYNC_SEND_OPTIONS, db });
  }
  return rows.length;
}

export async function sendDueSyncs(
  pool: Pick<Pool, 'connect'>,
  queue: Pick<PgBoss, 'send'>,
  stopped: () => boolean = () => false,
): Promise<number> {
  let sent = 0;
  while (!stopped()) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const batch = await sendBatch(client, queue);
      await client.query('COMMIT');
      sent += batch;
      if (batch < BATCH) break;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  return sent;
}
