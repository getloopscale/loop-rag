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

  it('the pg-boss pool logs the error of a terminated connection and the process survives', async () => {
    const warn = vi.fn<(msg: string) => void>();
    const queue: PgBoss | undefined = resolveQueue({ env: { LOOPRAG_PG_URI: requireDbUrl() }, warn });
    expect(queue).toBeDefined();
    if (queue === undefined) return;
    await queue.start();
    try {
      // pg-boss tags its connections with the application_name it was given. Its startup
      // queries may still be returning, so wait until one of them is back in the pool idle.
      const idlePids = await vi.waitFor(
        async () => {
          const { rows } = await admin.query<{ pid: number }>(
            `SELECT pid FROM pg_stat_activity
              WHERE application_name = 'looprag-api' AND state = 'idle' AND pid <> pg_backend_pid()`,
          );
          expect(rows.length, 'precondition: pg-boss holds at least one idle connection').toBeGreaterThan(0);
          return rows.map((r) => r.pid);
        },
        { timeout: 10_000 },
      );

      await terminate(idlePids);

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
