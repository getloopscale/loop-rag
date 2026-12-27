/** Which writes of the worker wait for the disk. */
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { purgeExpiredTrash } from '../../src/server/queue/trash-purge.js';
import { resolveQueue } from '../../src/server/queue/queue.js';
import { resolvePool } from '../../src/server.js';

import { setupCleanDb } from './_helpers/db.js';
import { seedWorkspaceCollection } from './_helpers/documents.js';
import { describeIntegration, requireDbUrl } from './_helpers/env.js';

const commitOf = async (sql: Pick<Pool | PoolClient, 'query'>): Promise<unknown> =>
  (await sql.query<{ synchronous_commit: string }>('SHOW synchronous_commit')).rows[0]?.synchronous_commit;

describeIntegration('the writes of the worker', () => {
  setupCleanDb({ beforeEach: beforeAll, afterAll });
  const env = { LOOPRAG_PG_URI: requireDbUrl() };
  const warn = vi.fn();
  const worker = resolvePool({ env, warn, asynchronousCommit: true })!;
  const server = resolvePool({ env, warn })!;
  afterAll(() => Promise.all([worker.end(), server.end()]));

  it('do not wait for the disk, in the queue either, and the ones of the server do', async () => {
    expect(await commitOf(worker)).toBe('off');
    expect(await commitOf(server)).toBe('on');

    const queue = resolveQueue({ env, warn, pool: worker })!;
    const { rows } = await queue.getDb().executeSql('SHOW synchronous_commit', []);
    expect(rows).toEqual([{ synchronous_commit: 'off' }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('wait for the disk when they empty the trash, and only then', async () => {
    await seedWorkspaceCollection('default', 'col_trash');
    await worker.query(
      `INSERT INTO documents (id, collection_id, status, name, source_type, deleted_at)
       VALUES ('doc_trash', 'col_trash', 'ready', 'old', 'wiki', now() - interval '40 days')`,
    );
    const client = await worker.connect();
    try {
      let during: unknown;
      const inOneTransaction = {
        query: async (text: string, values: unknown[]) => {
          await client.query('BEGIN');
          const result = await client.query(text, values);
          if (result.rowCount === 1) during = await commitOf(client);
          await client.query('COMMIT');
          return result;
        },
      };
      expect(await purgeExpiredTrash(inOneTransaction as unknown as Pool)).toBe(1);
      expect(during).toBe('on');
      expect(await commitOf(client)).toBe('off');
    } finally {
      client.release();
    }
  });
});
