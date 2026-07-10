/**
 * ROADMAP-v4 M0 (T3.1) — Dropbox connection isolation against REAL Postgres.
 *
 * Proves the SAME Model-B guarantee as M12 holds for a `dropbox` connection: it is
 * workspace-scoped (tenant B cannot resolve tenant A's connection) and its OAuth
 * refresh_token is encrypted at rest. Reuses the workspace-scoped connections store
 * unchanged — the provider changes, the isolation invariant does not.
 *
 * Suite SKIPS when LOOPKNOWLEDGE_PG_URI is absent (per describeIntegration).
 */
import { randomBytes } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createCredentialVault } from '../../src/server/connectors/credential-vault.js';
import { createPostgresConnectionsRepository } from '../../src/server/store/connections-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const vault = createCredentialVault(randomBytes(32));

async function seedCollection(id: string, workspaceId = 'default'): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3)', [id, `t-${id}`, workspaceId]);
}

describeIntegration('v4 M0 Dropbox connection isolation → Postgres', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_dropbox_connection_is_workspace_scoped', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_dbx', 'default');
    const repo = createPostgresConnectionsRepository(pool);

    const enc = vault.encrypt(JSON.stringify({ accessToken: '', refreshToken: 'dbx-secret-rt', expiresAt: 0 }));
    const conn = await repo.create('default', {
      collection_id: 'col_iso_dbx',
      provider_id: 'dropbox',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });

    // owner resolves it; tenant B does not (isolation)
    expect(await repo.get('default', conn.id)).toMatchObject({ id: conn.id, provider_id: 'dropbox' });
    expect(await repo.get('ws_b', conn.id)).toBeUndefined();

    // the refresh_token is encrypted at rest (plaintext not in the stored row)
    const row = await pool.query('SELECT encrypted_credentials FROM connections WHERE id = $1', [conn.id]);
    expect(row.rows[0].encrypted_credentials).not.toContain('dbx-secret-rt');
  });
});
