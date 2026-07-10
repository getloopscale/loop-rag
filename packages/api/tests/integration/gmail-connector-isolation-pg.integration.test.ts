/**
 * ROADMAP-v4 M1 (T3.1) — Gmail connection isolation against REAL Postgres.
 *
 * Proves the Model-B guarantee holds for a `gmail` connection: workspace-scoped
 * (tenant B cannot resolve tenant A's connection) and the OAuth refresh_token is
 * encrypted at rest. Reuses the workspace-scoped connections store unchanged.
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

describeIntegration('v4 M1 Gmail connection isolation → Postgres', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_gmail_connection_is_workspace_scoped', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_gmail', 'default');
    const repo = createPostgresConnectionsRepository(pool);

    const enc = vault.encrypt(JSON.stringify({ accessToken: '', refreshToken: 'gmail-secret-rt', expiresAt: 0 }));
    const conn = await repo.create('default', {
      collection_id: 'col_iso_gmail',
      provider_id: 'gmail',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });

    expect(await repo.get('default', conn.id)).toMatchObject({ id: conn.id, provider_id: 'gmail' });
    expect(await repo.get('ws_b', conn.id)).toBeUndefined();

    const row = await pool.query('SELECT encrypted_credentials FROM connections WHERE id = $1', [conn.id]);
    expect(row.rows[0].encrypted_credentials).not.toContain('gmail-secret-rt');
  });
});
