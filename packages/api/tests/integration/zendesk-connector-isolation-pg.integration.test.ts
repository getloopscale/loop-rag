/** ROADMAP-v4 M5 (T3.1) — Zendesk connection isolation against REAL Postgres. SKIPS without LOOPKNOWLEDGE_PG_URI. */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createCredentialVault } from '../../src/server/connectors/credential-vault.js';
import { serializeZendeskConfig } from '../../src/server/connectors/zendesk-connector.js';
import { createPostgresConnectionsRepository } from '../../src/server/store/connections-store-pg.js';
import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const vault = createCredentialVault(randomBytes(32));
async function seedCollection(id: string, ws = 'default'): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3)', [id, `t-${id}`, ws]);
}

describeIntegration('v4 M5 Zendesk connection isolation → Postgres', () => {
  setupCleanDb({ beforeEach, afterAll });
  it('test_zendesk_connection_is_workspace_scoped', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_zd', 'default');
    const repo = createPostgresConnectionsRepository(pool);
    const enc = vault.encrypt(serializeZendeskConfig({ subdomain: 'acme', email: 'a@b.c', apiToken: 'zd_secret_tok' }));
    const conn = await repo.create('default', { collection_id: 'col_iso_zd', provider_id: 'zendesk', encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag });
    expect(await repo.get('default', conn.id)).toMatchObject({ id: conn.id, provider_id: 'zendesk' });
    expect(await repo.get('ws_b', conn.id)).toBeUndefined();
    const row = await pool.query('SELECT encrypted_credentials FROM connections WHERE id = $1', [conn.id]);
    expect(row.rows[0].encrypted_credentials).not.toContain('zd_secret_tok');
  });
});
