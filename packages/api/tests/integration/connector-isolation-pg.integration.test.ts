/**
 * M12 connector-foundation (T5.1) — connection isolation against REAL Postgres.
 *
 * Proves migration 0016 (the connections table) works on a live DB and that a
 * connection + its encrypted credentials are workspace-scoped — tenant B cannot
 * resolve tenant A's connection (invariant workspace_id == tenant_id).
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

describeIntegration('M12 connection isolation → Postgres', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('a connection is workspace-scoped — tenant B cannot resolve tenant A connection', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_a', 'default');
    const repo = createPostgresConnectionsRepository(pool);

    const enc = vault.encrypt(JSON.stringify({ accessToken: '', refreshToken: 'secret-rt', expiresAt: 0 }));
    const conn = await repo.create('default', {
      collection_id: 'col_iso_a',
      provider_id: 'google-drive',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });

    // owner resolves it; tenant B does not (isolation)
    expect(await repo.get('default', conn.id)).toMatchObject({ id: conn.id });
    expect(await repo.get('ws_b', conn.id)).toBeUndefined();

    // the stored credential is encrypted (the plaintext refresh_token is not in the row)
    const row = await pool.query('SELECT encrypted_credentials FROM connections WHERE id = $1', [conn.id]);
    expect(row.rows[0].encrypted_credentials).not.toContain('secret-rt');
  });

  // M13 T3.2 — the SAME isolation guarantee holds for a Notion connection: the
  // provider changes but workspace_id == tenant_id is enforced by the reused
  // workspace-scoped store, and the long-lived token is encrypted at rest.
  it('a Notion connection is workspace-scoped — tenant B cannot resolve tenant A Notion connection; token encrypted at rest', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_notion', 'default');
    const repo = createPostgresConnectionsRepository(pool);

    // Notion: long-lived token, no refresh, far-future expiry.
    const enc = vault.encrypt(JSON.stringify({ accessToken: 'secret_notion-tok', refreshToken: '', expiresAt: Number.MAX_SAFE_INTEGER }));
    const conn = await repo.create('default', {
      collection_id: 'col_iso_notion',
      provider_id: 'notion',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });

    expect(await repo.get('default', conn.id)).toMatchObject({ id: conn.id, provider_id: 'notion' });
    expect(await repo.get('ws_b', conn.id)).toBeUndefined();

    const row = await pool.query('SELECT encrypted_credentials FROM connections WHERE id = $1', [conn.id]);
    expect(row.rows[0].encrypted_credentials).not.toContain('notion-tok');
  });

  it('a cross-tenant status/cursor update is a no-op (isolation on writes)', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_b', 'default');
    const repo = createPostgresConnectionsRepository(pool);
    const enc = vault.encrypt(JSON.stringify({ accessToken: '', refreshToken: 'r', expiresAt: 0 }));
    const conn = await repo.create('default', {
      collection_id: 'col_iso_b', provider_id: 'google-drive',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });

    // tenant B tries to advance A's cursor — must not affect A's row
    await repo.updateCursor('ws_b', conn.id, 'hijacked');
    expect((await repo.get('default', conn.id))?.cursor).toBeNull();
  });

  it('SEC-01: a pool-backed app with no CONNECTOR_VAULT_KEY fails closed (connect → 503)', async () => {
    const prev = process.env['CONNECTOR_VAULT_KEY'];
    delete process.env['CONNECTOR_VAULT_KEY'];
    try {
      // pool present (→ resolveCredentialVault returns undefined without a key) +
      // a stub verifier so the request passes auth and reaches the vault check.
      const app = createApp({
        pool: await getPool(),
        authVerifier: {
          resolvePrincipal: () =>
            Promise.resolve({ workspaceId: 'default', userId: 'u', role: 'member' as const, scopes: ['rag:read', 'rag:write'] }),
          verify: () => Promise.resolve(true),
        },
      });
      const res = await app.request('/v1/connectors/google-drive/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
        body: JSON.stringify({ collection_id: 'c', refresh_token: 'real-token' }),
      });
      // fail-closed: never encrypt a real token under a fake key
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe('connector_vault_unconfigured');

      // M13 parity: the Notion connect route fail-closes identically (never stores a
      // Notion token under a fake key).
      const notionRes = await app.request('/v1/connectors/notion/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
        body: JSON.stringify({ collection_id: 'c', token: 'real-notion-token' }),
      });
      expect(notionRes.status).toBe(503);
      expect(((await notionRes.json()) as { error: string }).error).toBe('connector_vault_unconfigured');
    } finally {
      if (prev !== undefined) process.env['CONNECTOR_VAULT_KEY'] = prev;
    }
  });
});
