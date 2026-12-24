/**
 * The default collection is per TENANT, not one per installation.
 *
 * `collections_one_default` is a partial unique index (`WHERE is_default = true`).
 * Until migration 0028 it covered only `(is_default)`, and the predicate admits a
 * single row in the whole table: the first customer to mark a collection
 * as default locked every other one out of the same capability. Measured
 * before the fix, with the full chain applied:
 *
 *   Key (is_default)=(t) already exists
 *
 * It is not a leak: no customer sees another's data. It is coupling: from the second
 * one on, each loses a capability because of the first, and the error even confirms
 * that the key exists somewhere.
 *
 * The test pins BOTH halves, because fixing only the first would produce an
 * index that is good for nothing: two tenants can each have their default, and the
 * same tenant still cannot have two.
 *
 * @see packages/core/src/infrastructure/db/migrations/0028_default_collection_per_workspace.sql
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

describeIntegration('collections: the default is per workspace (0028)', () => {
  setupCleanDb({ beforeEach, afterAll });

  const insertDefault = async (id: string, workspace: string): Promise<void> => {
    const pool = await getPool();
    await pool.query(
      `INSERT INTO workspaces (id, name) VALUES ($1, $1) ON CONFLICT (id) DO NOTHING`,
      [workspace],
    );
    // The NAME is derived from the id, not from the workspace. Two collections of the same
    // tenant with the same name would collide first, on `collections_workspace_name`,
    // and the test would pass for the wrong reason, asserting on the name index
    // while believing it asserts on the default one.
    await pool.query(
      `INSERT INTO collections (id, workspace_id, name, is_default) VALUES ($1, $2, $3, true)`,
      [id, workspace, `default-${id}`],
    );
  };

  it('two workspaces can each have their own default collection', async () => {
    await insertDefault('col-ws-a', 'ws-default-a');
    // Before 0028 this second row failed with 23505, and the reason was that the
    // first tenant had arrived earlier.
    await insertDefault('col-ws-b', 'ws-default-b');

    const pool = await getPool();
    const { rows } = await pool.query<{ workspace_id: string }>(
      `SELECT workspace_id FROM collections WHERE is_default = true ORDER BY workspace_id`,
    );
    expect(rows.map((r) => r.workspace_id)).toEqual(['ws-default-a', 'ws-default-b']);
  });

  it('the same workspace still cannot have two', async () => {
    // The other half: widening the key must not turn the index into decoration.
    await insertDefault('col-unica', 'ws-default-c');

    // The assertion is on the CONSTRAINT, not on the sentence: the Postgres error text
    // does not name the index (it goes in the `constraint` field), and matching the
    // sentence would accept any other uniqueness violation as if it were this one.
    const error = await insertDefault('col-second', 'ws-default-c').catch(
      (e: unknown) => e as { code?: string; constraint?: string },
    );
    expect(error?.code, 'expected a uniqueness violation').toBe('23505');
    expect(error?.constraint).toBe('collections_one_default');
  });
});
