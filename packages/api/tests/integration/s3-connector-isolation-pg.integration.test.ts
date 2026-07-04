/**
 * M15 (T5.1) — Amazon S3 connection isolation against REAL Postgres.
 *
 * Proves the invariant `workspace_id == tenant_id` holds for the first NON-OAuth
 * provider: an `s3` connection owned by `default` is not resolvable by tenant B,
 * and the static IAM secret is encrypted at rest (never plaintext). Mirrors
 * `microsoft365-connector-isolation-pg` — the store is reused unchanged, so this
 * is the regression proof that the M15 non-OAuth seam did not weaken isolation.
 *
 * Suite SKIPS when LOOPKNOWLEDGE_PG_URI is absent (per describeIntegration).
 */
import { randomBytes } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createCredentialVault } from '../../src/server/connectors/credential-vault.js';
import { createPostgresConnectionsRepository } from '../../src/server/store/connections-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const vault = createCredentialVault(randomBytes(32));

async function seedCollection(id: string, workspaceId = 'default'): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3)', [id, `t-${id}`, workspaceId]);
}

describeIntegration('M15 Amazon S3 connection isolation → Postgres', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('an s3 connection is workspace-scoped — tenant B cannot resolve it; secret encrypted at rest', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_s3', 'default');
    const repo = createPostgresConnectionsRepository(pool);

    // S3: static IAM access-key/secret + bucket config (non-OAuth) — no token to refresh.
    const enc = vault.encrypt(JSON.stringify({
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'wJalrXUtn-super-secret-key',
      region: 'us-east-1',
      bucket: 'my-docs',
    }));
    const conn = await repo.create('default', {
      collection_id: 'col_iso_s3',
      provider_id: 's3',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });

    // owner resolves it; tenant B does not (isolation invariant)
    expect(await repo.get('default', conn.id)).toMatchObject({ id: conn.id, provider_id: 's3' });
    expect(await repo.get('ws_b', conn.id)).toBeUndefined();

    // the stored credential is encrypted (the plaintext secret is not in the row)
    const row = await pool.query('SELECT encrypted_credentials FROM connections WHERE id = $1', [conn.id]);
    expect(row.rows[0].encrypted_credentials).not.toContain('super-secret');
  });

  it('a cross-tenant cursor advance on an s3 connection is a no-op (write isolation)', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_s3_w', 'default');
    const repo = createPostgresConnectionsRepository(pool);
    const enc = vault.encrypt(JSON.stringify({ accessKeyId: 'a', secretAccessKey: 's', region: 'r', bucket: 'b' }));
    const conn = await repo.create('default', {
      collection_id: 'col_iso_s3_w', provider_id: 's3',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });

    // tenant B tries to advance A's S3 continuation cursor — must not affect A's row
    await repo.updateCursor('ws_b', conn.id, 'hijacked-continuation-token');
    expect((await repo.get('default', conn.id))?.cursor).toBeNull();
  });

  it('SEC: the s3 connect route fails closed with no CONNECTOR_VAULT_KEY (503)', async () => {
    const prev = process.env['CONNECTOR_VAULT_KEY'];
    delete process.env['CONNECTOR_VAULT_KEY'];
    try {
      const app = createApp({
        pool: await getPool(),
        authVerifier: {
          resolvePrincipal: () =>
            Promise.resolve({ workspaceId: 'default', userId: 'u', role: 'member' as const, scopes: ['rag:read', 'rag:write'] }),
          verify: () => Promise.resolve(true),
        },
      });
      const res = await app.request('/v1/connectors/s3/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
        body: JSON.stringify({ collection_id: 'c', access_key_id: 'a', secret_access_key: 'real-secret', region: 'r', bucket: 'b' }),
      });
      // fail-closed: never encrypt a real secret under a fake key
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe('connector_vault_unconfigured');
    } finally {
      if (prev !== undefined) process.env['CONNECTOR_VAULT_KEY'] = prev;
    }
  });
});
