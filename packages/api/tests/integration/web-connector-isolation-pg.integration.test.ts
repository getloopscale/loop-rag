/**
 * M16 (T5.1) — Web-crawler connection isolation against REAL Postgres.
 *
 * Proves the invariant `workspace_id == tenant_id` holds for the first NO-CREDENTIAL
 * provider: a `web` connection owned by `default` is not resolvable by tenant B, the
 * crawl config is stored PLAINTEXT (no secret at rest), and the connect route works
 * WITHOUT a vault. Mirrors `s3-connector-isolation-pg` — the store is reused unchanged,
 * so this is the regression proof that the M16 no-credential seam did not weaken isolation.
 *
 * Suite SKIPS when LOOPKNOWLEDGE_PG_URI is absent (per describeIntegration).
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createPostgresConnectionsRepository } from '../../src/server/store/connections-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

async function seedCollection(id: string, workspaceId = 'default'): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3)', [id, `t-${id}`, workspaceId]);
}

describeIntegration('M16 Web-crawler connection isolation → Postgres', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('a web connection is workspace-scoped — tenant B cannot resolve it; config stored plaintext (no secret)', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_web', 'default');
    const repo = createPostgresConnectionsRepository(pool);

    // Web: a plaintext crawl config, empty iv/tag (no credential, no encryption).
    const config = JSON.stringify({ seedUrl: 'https://docs.example.com/', maxDepth: 2, maxPages: 50 });
    const conn = await repo.create('default', {
      collection_id: 'col_iso_web',
      provider_id: 'web',
      encrypted_credentials: config,
      credentials_iv: '',
      credentials_tag: '',
    });

    // owner resolves it; tenant B does not (isolation invariant)
    expect(await repo.get('default', conn.id)).toMatchObject({ id: conn.id, provider_id: 'web' });
    expect(await repo.get('ws_b', conn.id)).toBeUndefined();

    // the config is stored plaintext with empty iv/tag (no secret to leak, no encryption)
    const row = await pool.query('SELECT encrypted_credentials, credentials_iv, credentials_tag FROM connections WHERE id = $1', [conn.id]);
    expect(row.rows[0].credentials_iv).toBe('');
    expect(row.rows[0].credentials_tag).toBe('');
    expect(JSON.parse(row.rows[0].encrypted_credentials).seedUrl).toBe('https://docs.example.com/');
  });

  it('a cross-tenant cursor advance on a web connection is a no-op (write isolation)', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso_web_w', 'default');
    const repo = createPostgresConnectionsRepository(pool);
    const config = JSON.stringify({ seedUrl: 'https://x.example.com/', maxDepth: 1, maxPages: 10 });
    const conn = await repo.create('default', {
      collection_id: 'col_iso_web_w', provider_id: 'web',
      encrypted_credentials: config, credentials_iv: '', credentials_tag: '',
    });

    await repo.updateCursor('ws_b', conn.id, 'hijacked');
    expect((await repo.get('default', conn.id))?.cursor).toBeNull();
  });

  it('the web connect route creates a connection WITHOUT a vault (no-credential path)', async () => {
    const pool = await getPool();
    await seedCollection('col_web_novault', 'default');
    // No CONNECTOR_VAULT_KEY — the web route must NOT require one (unlike the OAuth/S3 routes).
    const prev = process.env['CONNECTOR_VAULT_KEY'];
    delete process.env['CONNECTOR_VAULT_KEY'];
    try {
      const app = createApp({
        pool,
        authVerifier: {
          resolvePrincipal: () =>
            Promise.resolve({ workspaceId: 'default', userId: 'u', role: 'member' as const, scopes: ['rag:read', 'rag:write'] }),
          verify: () => Promise.resolve(true),
        },
      });
      const res = await app.request('/v1/connectors/web/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
        body: JSON.stringify({ collection_id: 'col_web_novault', seed_url: 'https://docs.example.com/' }),
      });
      // 201 even with NO vault — the no-credential path (vault is optional for web).
      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body['provider_id']).toBe('web');
    } finally {
      if (prev !== undefined) process.env['CONNECTOR_VAULT_KEY'] = prev;
    }
  });
});
