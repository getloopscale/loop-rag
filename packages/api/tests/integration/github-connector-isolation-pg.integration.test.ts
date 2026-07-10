/**
 * ROADMAP-v4 M2 (T3.1) — GitHub connection isolation against REAL Postgres.
 *
 * Proves the Model-B guarantee holds for a `github` connection: workspace-scoped
 * (tenant B cannot resolve tenant A's connection) and the static token (in the
 * `{token, repos}` config blob) is encrypted at rest.
 *
 * Suite SKIPS when LOOPKNOWLEDGE_PG_URI is absent (per describeIntegration).
 */
import { randomBytes } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createCredentialVault } from '../../src/server/connectors/credential-vault.js';
import { serializeGithubConfig } from '../../src/server/connectors/github-connector.js';
import { createPostgresConnectionsRepository } from '../../src/server/store/connections-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const vault = createCredentialVault(randomBytes(32));

async function seedCollection(id: string, workspaceId = 'default'): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3)', [id, `t-${id}`, workspaceId]);
}

describeIntegration('v4 M2 GitHub connection isolation → Postgres', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_github_connection_is_workspace_scoped', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_gh', 'default');
    const repo = createPostgresConnectionsRepository(pool);

    const enc = vault.encrypt(serializeGithubConfig({ token: 'ghp_secret_token', repos: ['o/r'] }));
    const conn = await repo.create('default', {
      collection_id: 'col_iso_gh',
      provider_id: 'github',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });

    expect(await repo.get('default', conn.id)).toMatchObject({ id: conn.id, provider_id: 'github' });
    expect(await repo.get('ws_b', conn.id)).toBeUndefined();

    const row = await pool.query('SELECT encrypted_credentials FROM connections WHERE id = $1', [conn.id]);
    expect(row.rows[0].encrypted_credentials).not.toContain('ghp_secret_token');
  });
});
