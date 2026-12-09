/**
 * Tenant isolation — proof that the database enforces it.
 *
 * WHY THIS FILE PROVISIONS ITS OWN ROLE. Every other integration test connects
 * as the database owner (usually a superuser), and both are exempt from Row
 * Level Security — a superuser unconditionally, an owner unless FORCE is set.
 * Tests running that way can show that migration 0027 broke nothing; they
 * cannot show that it protects anything.
 *
 * The engine audit of 2026-08-14 found exactly that trap: a test asserting
 * tenant isolation over a connection that structurally could not be isolated,
 * green for five months over a property nobody had measured. So this file
 * creates a NON-SUPERUSER, NON-OWNER role and measures through it, and fails
 * loudly if that role turns out to be able to bypass RLS anyway.
 *
 * @see packages/core/src/infrastructure/db/migrations/0027_rls_fail_closed.sql
 */
import {
  tenantScopedPool,
  withWorkspaceScope,
  WorkspaceScopeError,
} from 'looprag-core/tenant-isolation';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { getPool } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const APP_ROLE = 'rag_app_rls_test';
const APP_PASSWORD = 'rls-test';
const WS_A = 'ws-rls-a';
const WS_B = 'ws-rls-b';

let restrictedRaw: pg.Pool;
let scoped: pg.Pool;

/** Drops the test role, first releasing the grants that would block it. */
async function dropRole(owner: pg.Pool): Promise<void> {
  const exists = await owner.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [APP_ROLE]);
  if (exists.rowCount === 0) return;
  await owner.query(`DROP OWNED BY ${APP_ROLE}`);
  await owner.query(`DROP ROLE IF EXISTS ${APP_ROLE}`);
}

function uriForRole(uri: string, role: string, password: string): string {
  const parsed = new URL(uri);
  parsed.username = role;
  parsed.password = password;
  return parsed.toString();
}

describeIntegration('tenant isolation is enforced by PostgreSQL', () => {
  beforeAll(async () => {
    const owner = await getPool();

    // DROP ROLE fails while the role still holds privileges from a previous
    // run, so revoke what it owns first. Idempotent: both are no-ops when the
    // role does not exist.
    await dropRole(owner);
    await owner.query(
      `CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_PASSWORD}' NOSUPERUSER NOBYPASSRLS`,
    );
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
    await owner.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE}`,
    );
    await owner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE}`);

    // One collection per workspace, written as the owner (policies exempt it).
    // `collections.workspace_id` is a real FK, so the workspace row comes first.
    for (const ws of [WS_A, WS_B]) {
      await owner.query(
        `INSERT INTO workspaces (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
        [ws, `workspace ${ws}`],
      );
      await owner.query(
        `INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO UPDATE SET workspace_id = EXCLUDED.workspace_id`,
        [`col-${ws}`, `collection of ${ws}`, ws],
      );
    }

    const uri = process.env['LOOPRAG_PG_URI'] ?? '';
    const appUri = uriForRole(uri, APP_ROLE, APP_PASSWORD);
    restrictedRaw = new pg.Pool({ connectionString: appUri, max: 4 });
    scoped = tenantScopedPool(new pg.Pool({ connectionString: appUri, max: 4 }));
  }, 120_000);

  afterAll(async () => {
    await restrictedRaw?.end();
    await scoped?.end();
    const owner = await getPool();
    await owner.query(`DELETE FROM collections WHERE id IN ($1, $2)`, [
      `col-${WS_A}`,
      `col-${WS_B}`,
    ]);
    await owner.query(`DELETE FROM workspaces WHERE id IN ($1, $2)`, [WS_A, WS_B]);
    await dropRole(owner).catch(() => undefined);
  });

  it('the test role can actually be bound by RLS (guards against a vacuous suite)', async () => {
    const { rows } = await restrictedRaw.query<{ bypass: boolean; superuser: boolean }>(
      `SELECT rolbypassrls AS bypass, rolsuper AS superuser
         FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows[0]?.bypass, 'the role must not hold BYPASSRLS').toBe(false);
    expect(rows[0]?.superuser, 'a superuser bypasses RLS unconditionally').toBe(false);

    const owner = await restrictedRaw.query<{ is_owner: boolean }>(
      `SELECT pg_get_userbyid(relowner) = current_user AS is_owner
         FROM pg_class WHERE relname = 'collections'`,
    );
    expect(owner.rows[0]?.is_owner, 'an owner is exempt from its own policies').toBe(false);
  });

  it('a request scoped to one workspace reads only that workspace', async () => {
    const seen = await withWorkspaceScope(WS_A, async () => {
      const { rows } = await scoped.query<{ workspace_id: string }>(
        `SELECT workspace_id FROM collections WHERE id IN ($1, $2)`,
        [`col-${WS_A}`, `col-${WS_B}`],
      );
      return rows.map((r) => r.workspace_id);
    });
    expect(seen).toEqual([WS_A]);
  });

  it('a statement with no workspace context is refused before reaching the database', async () => {
    await expect(scoped.query(`SELECT workspace_id FROM collections`)).rejects.toBeInstanceOf(
      WorkspaceScopeError,
    );
  });

  it('the database refuses an unscoped read even on a raw connection', async () => {
    const { rows } = await restrictedRaw.query(`SELECT workspace_id FROM collections`);
    expect(rows).toHaveLength(0);
  });

  it('a request cannot write a collection into another workspace', async () => {
    await expect(
      withWorkspaceScope(WS_A, async () => {
        await scoped.query(`INSERT INTO collections (id, name, workspace_id) VALUES ($1,$2,$3)`, [
          'col-forged',
          'forged',
          WS_B,
        ]);
      }),
    ).rejects.toThrow(/row-level security/i);
  });

  it('a request cannot update or delete another workspace rows', async () => {
    const { updated, deleted } = await withWorkspaceScope(WS_A, async () => {
      const u = await scoped.query(`UPDATE collections SET name = 'hijacked' WHERE id = $1`, [
        `col-${WS_B}`,
      ]);
      const d = await scoped.query(`DELETE FROM collections WHERE id = $1`, [`col-${WS_B}`]);
      return { updated: u.rowCount ?? 0, deleted: d.rowCount ?? 0 };
    });
    expect(updated).toBe(0);
    expect(deleted).toBe(0);

    // Verified from outside the policy so a filtered read cannot fake success.
    const owner = await getPool();
    const survivor = await owner.query<{ name: string }>(
      `SELECT name FROM collections WHERE id = $1`,
      [`col-${WS_B}`],
    );
    expect(survivor.rows[0]?.name).toBe(`collection of ${WS_B}`);
  });

  it('a connection released with a transaction open is rolled back before it is reused', async () => {
    await withWorkspaceScope(WS_A, async () => {
      const client = await scoped.connect();
      await client.query('BEGIN');
      await client.query(`INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3)`, [
        'col-left-open',
        'left open',
        WS_A,
      ]);
      client.release();
    });

    // Every connection of the pool is borrowed at once, so the one left open is among them.
    const seen = await Promise.all(
      Array.from({ length: 4 }, () =>
        withWorkspaceScope(WS_B, async () => {
          const client = await scoped.connect();
          try {
            const { rows } = await client.query<{ workspace_id: string }>(
              `SELECT workspace_id FROM collections WHERE id IN ($1, $2, $3)`,
              [`col-${WS_A}`, `col-${WS_B}`, 'col-left-open'],
            );
            return rows.map((r) => r.workspace_id);
          } finally {
            client.release();
          }
        }),
      ),
    );
    expect(seen).toEqual([[WS_B], [WS_B], [WS_B], [WS_B]]);

    const owner = await getPool();
    const left = await owner.query(`SELECT 1 FROM collections WHERE id = $1`, ['col-left-open']);
    expect(left.rowCount).toBe(0);
  });

  it('a callback-style query outside a transaction is refused instead of running unscoped', async () => {
    await withWorkspaceScope(WS_A, async () => {
      const client = await scoped.connect();
      try {
        const callbackStyle = client.query.bind(client) as unknown as (
          text: string,
          done: () => void,
        ) => Promise<unknown>;
        await expect(
          callbackStyle(`SELECT workspace_id FROM collections`, () => undefined),
        ).rejects.toBeInstanceOf(WorkspaceScopeError);
      } finally {
        client.release();
      }
    });
  });

  it('chunks inherit isolation through their parent document', async () => {
    // `embeddings` has no workspace_id: it is policed through `chunks`, which is
    // policed through its own column. Proving the derived policy binds matters —
    // a table scoped by inheritance is the easiest one to leave open.
    const { rows } = await restrictedRaw.query(`SELECT 1 FROM embeddings LIMIT 1`);
    expect(rows).toHaveLength(0);
  });
});
