/**
 * ROADMAP-v4 M3 (T3.1) — Salesforce connection isolation against REAL Postgres.
 * Workspace-scoped + refresh_token encrypted at rest. SKIPS without LOOPKNOWLEDGE_PG_URI.
 */
import { randomBytes } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createCredentialVault } from '../../src/server/connectors/credential-vault.js';
import { serializeSalesforceConfig } from '../../src/server/connectors/salesforce-connector.js';
import { createPostgresConnectionsRepository } from '../../src/server/store/connections-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const vault = createCredentialVault(randomBytes(32));

async function seedCollection(id: string, workspaceId = 'default'): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3)', [id, `t-${id}`, workspaceId]);
}

describeIntegration('v4 M3 Salesforce connection isolation → Postgres', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_salesforce_connection_is_workspace_scoped', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_sf', 'default');
    const repo = createPostgresConnectionsRepository(pool);

    const enc = vault.encrypt(serializeSalesforceConfig({ refreshToken: 'sf_secret_rt', instanceUrl: 'https://x.my', object: 'Case', fields: ['Subject'] }));
    const conn = await repo.create('default', {
      collection_id: 'col_iso_sf', provider_id: 'salesforce',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });

    expect(await repo.get('default', conn.id)).toMatchObject({ id: conn.id, provider_id: 'salesforce' });
    expect(await repo.get('ws_b', conn.id)).toBeUndefined();
    const row = await pool.query('SELECT encrypted_credentials FROM connections WHERE id = $1', [conn.id]);
    expect(row.rows[0].encrypted_credentials).not.toContain('sf_secret_rt');
  });
});
