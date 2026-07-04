/**
 * M18 (T6.1) — Atlassian (confluence + jira) connection isolation against REAL Postgres.
 *
 * Proves the invariant `workspace_id == tenant_id` holds for both Atlassian provider_ids:
 * a `confluence`/`jira` connection owned by `default` is not resolvable by tenant B, and
 * the encrypted Atlassian refresh_token is not stored as plaintext at rest. Mirrors
 * `microsoft365-connector-isolation-pg` — the store + connect-route seam are reused
 * unchanged, so this is the regression proof that the M18 two-provider-id refresh axis did
 * not weaken isolation or the fail-closed vault gate.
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

describeIntegration('M18 Atlassian connection isolation → Postgres', () => {
  setupCleanDb({ beforeEach, afterAll });

  it.each(['confluence', 'jira'] as const)(
    'a %s connection is workspace-scoped — tenant B cannot resolve it; refresh_token encrypted at rest',
    async (provider) => {
      const pool = await getPool();
      await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
      await seedCollection(`col_iso_${provider}`, 'default');
      const repo = createPostgresConnectionsRepository(pool);

      // Atlassian: a rotating refresh_token, an expired access token (first sync refreshes).
      const enc = vault.encrypt(JSON.stringify({ accessToken: '', refreshToken: 'atl-secret-refresh', expiresAt: 0 }));
      const conn = await repo.create('default', {
        collection_id: `col_iso_${provider}`,
        provider_id: provider,
        encrypted_credentials: enc.ciphertext,
        credentials_iv: enc.iv,
        credentials_tag: enc.tag,
      });

      // owner resolves it; tenant B does not (isolation invariant)
      expect(await repo.get('default', conn.id)).toMatchObject({ id: conn.id, provider_id: provider });
      expect(await repo.get('ws_b', conn.id)).toBeUndefined();

      // the stored credential is encrypted (the plaintext refresh_token is not in the row)
      const row = await pool.query('SELECT encrypted_credentials FROM connections WHERE id = $1', [conn.id]);
      expect(row.rows[0].encrypted_credentials).not.toContain('atl-secret-refresh');
    },
  );

  it('a cross-tenant cursor advance on an atlassian connection is a no-op (write isolation)', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_atl_w', 'default');
    const repo = createPostgresConnectionsRepository(pool);
    const enc = vault.encrypt(JSON.stringify({ accessToken: '', refreshToken: 'r', expiresAt: 0 }));
    const conn = await repo.create('default', {
      collection_id: 'col_iso_atl_w', provider_id: 'confluence',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });

    // tenant B tries to advance A's watermark cursor — must not affect A's row
    await repo.updateCursor('ws_b', conn.id, JSON.stringify({ since: 'hijacked' }));
    expect((await repo.get('default', conn.id))?.cursor).toBeNull();
  });

  it.each(['confluence', 'jira'] as const)(
    'SEC: the %s connect route fails closed with no CONNECTOR_VAULT_KEY (503)',
    async (provider) => {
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
        const res = await app.request(`/v1/connectors/${provider}/connect`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
          body: JSON.stringify({ collection_id: 'c', refresh_token: 'real-atlassian-token' }),
        });
        // fail-closed: never encrypt a real token under a fake key
        expect(res.status).toBe(503);
        expect(((await res.json()) as { error: string }).error).toBe('connector_vault_unconfigured');
      } finally {
        if (prev !== undefined) process.env['CONNECTOR_VAULT_KEY'] = prev;
      }
    },
  );
});
