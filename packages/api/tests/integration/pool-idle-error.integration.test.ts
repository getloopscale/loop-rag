/**
 * #202: a Postgres restart must not take the process down.
 *
 * node-postgres re-emits the connection error of an IDLE pooled client on the Pool, and
 * pg-boss re-emits the errors of its own internal pool on the PgBoss instance. Either emit,
 * with no listener, is an uncaught exception. Vitest fails the run on an uncaught exception,
 * so "the test finished green" is the survival assertion here.
 *
 * The preparation is what makes this real rather than vacuous: a fresh pool holds no client,
 * and killing the server then exercises nothing. Each case first proves an idle client exists,
 * then terminates exactly that backend, the way a restart or failover would.
 */
import pg from 'pg';
import type PgBoss from 'pg-boss';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { resolveQueue } from '../../src/server/queue/queue.js';
import { resolvePool } from '../../src/server.js';

import { describeIntegration, requireDbUrl } from './_helpers/env.js';

let admin: pg.Client;

async function terminate(pids: readonly number[]): Promise<void> {
  await admin.query('SELECT pg_terminate_backend(pid) FROM unnest($1::int[]) AS pid', [pids]);
}

describeIntegration('connection loss on an idle client (#202)', () => {
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: requireDbUrl() });
    await admin.connect();
  });

  afterAll(async () => {
    await admin.end();
  });

  it('the API pool logs the error of a terminated idle client and keeps serving', async () => {
    const warn = vi.fn<(msg: string) => void>();
    const pool = resolvePool({ env: { LOOPRAG_PG_URI: requireDbUrl() }, warn });
    expect(pool).toBeDefined();
    if (pool === undefined) return;
    try {
      const { rows } = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const pid = rows[0]?.pid;
      expect(pid).toBeTypeOf('number');
      expect(pool.idleCount, 'precondition: the client went back to the pool idle').toBeGreaterThan(0);

      await terminate([pid as number]);

      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringMatching(/idle client error/)), {
        timeout: 10_000,
      });
      const after = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      expect(after.rows[0]?.pid).not.toBe(pid);
    } finally {
      await pool.end();
    }
  });

  it('a client in use, between two queries, does not take the process down (#372)', async () => {
    const warn = vi.fn<(msg: string) => void>();
    const pool = resolvePool({ env: { LOOPRAG_PG_URI: requireDbUrl() }, warn });
    if (pool === undefined) throw new Error('no pool');
    try {
      const client = await pool.connect();
      const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      expect(pool.idleCount, 'precondition: the client is in use').toBe(0);

      await terminate([rows[0]!.pid]);

      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringMatching(/client error/)), { timeout: 10_000 });
      await expect(client.query('SELECT 1')).rejects.toThrow();
      client.release(true);
      await expect(pool.query('SELECT 1')).resolves.toBeDefined();
    } finally {
      await pool.end();
    }
  });

  it('the pg-boss pool logs the error of a terminated connection and the process survives', async () => {
    const warn = vi.fn<(msg: string) => void>();
    const queue: PgBoss | undefined = resolveQueue({ env: { LOOPRAG_PG_URI: requireDbUrl() }, warn });
    expect(queue).toBeDefined();
    if (queue === undefined) return;
    await queue.start();
    try {
      // Take the pid from a query that ran on the pg-boss pool itself. Matching on
      // application_name is not enough: the API pool uses the same name, and a backend of the
      // pool the previous case ended can still be listed as idle. Terminating that one leaves
      // pg-boss untouched, so no error is ever logged (3 of 15 local runs before this change).
      const { rows } = await queue.getDb().executeSql('SELECT pg_backend_pid() AS pid', []);
      const pid = (rows[0] as { pid: number } | undefined)?.pid;
      expect(pid).toBeTypeOf('number');
      await vi.waitFor(
        async () => {
          const { rows: state } = await admin.query<{ state: string }>(
            'SELECT state FROM pg_stat_activity WHERE pid = $1',
            [pid],
          );
          expect(state[0]?.state, 'precondition: the client went back to the pg-boss pool idle').toBe('idle');
        },
        { timeout: 10_000 },
      );

      await terminate([pid as number]);

      await vi.waitFor(
        () => expect(warn).toHaveBeenCalledWith(expect.stringMatching(/queue connection error/)),
        { timeout: 10_000 },
      );
      // And it still works: a fresh connection replaces the dead one.
      await expect(queue.getQueues()).resolves.toBeDefined();
    } finally {
      await queue.stop({ graceful: false, wait: true }).catch(() => undefined);
    }
  });
});
