/**
 * M12 connector-foundation (T4.3) — connector routes contract tests.
 * connect stores an encrypted credential scoped to the workspace (no token in
 * the response); both routes are rag:write; sync enqueues CONNECTOR_SYNC.
 */
import { randomBytes } from 'node:crypto';

import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import type { AuthVerifier, Principal } from '../../src/server/auth/auth-verifier.js';
import { createCredentialVault, CredentialDecryptError } from '../../src/server/connectors/credential-vault.js';
import { CONNECTOR_SYNC_SEND_OPTIONS } from '../../src/server/queue/queue.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';
import { createInMemoryConnectionsRepository } from '../../src/server/store/connections-store.js';
import { queueDatabase } from '../support/queue-database.js';

function makeFakeQueue(): PgBoss {
  return { ...queueDatabase, send: vi.fn(() => Promise.resolve('job-1')), cancel: vi.fn(() => Promise.resolve()) } as unknown as PgBoss;
}

async function connect(app: ReturnType<typeof createApp>, body: unknown): Promise<Response> {
  return app.request('/v1/connectors/google-drive/connect', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('connectors routes (M12 T4.3)', () => {
  it('writes a credential that a server from before the readers of the source cannot open', async () => {
    const connectorVaultKey = randomBytes(32).toString('hex');
    const vault = createCredentialVault(connectorVaultKey);
    const collectionsRepository = createInMemoryCollectionsRepository();
    const connectionsRepository = createInMemoryConnectionsRepository();
    const col = await collectionsRepository.create('default', { name: 'c1' });
    const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository, connectorVaultKey });
    const made = (await (await connect(app, { collection_id: col.id, refresh_token: 'r', readable_by: 'source' })).json()) as { id: string };
    const stored = (await connectionsRepository.get('default', made.id))!;
    const blob = { ciphertext: stored.encrypted_credentials, iv: stored.credentials_iv, tag: stored.credentials_tag };
    // It would open it like this, and bring every file for the whole workspace.
    expect(() => vault.decrypt(blob)).toThrow(CredentialDecryptError);
    expect(vault.decrypt(blob, 'readable_by=source')).toContain('refreshToken');
  });

  it('keeps the readers of the source only where it can, and refuses it anywhere else', async () => {
    const collectionsRepository = createInMemoryCollectionsRepository();
    const col = await collectionsRepository.create('default', { name: 'c1' });
    const app = createApp({ queue: makeFakeQueue(), connectionsRepository: createInMemoryConnectionsRepository(), collectionsRepository });
    const body = { collection_id: col.id, refresh_token: 'r' };
    expect(await (await connect(app, body)).json()).toMatchObject({ readable_by: 'workspace', readers_confirmed_at: null, unknown_reader_count: 0 });
    expect(await (await connect(app, { ...body, readable_by: 'source' })).json()).toMatchObject({ readable_by: 'source' });
    expect((await connect(app, { ...body, readable_by: 'me' })).status).toBe(422);
    for (const provider of ['dropbox', 'notion', 'slack']) {
      const refused = await app.request(`/v1/connectors/${provider}/connect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, bot_token: 'xoxb-1', readable_by: 'source' }),
      });
      expect(refused.status, provider).toBe(422);
      expect(await refused.json(), provider).toMatchObject({ error: 'invalid_readable_by' });
    }
  });

  it('connect stores an encrypted credential scoped to the workspace; response has no token', async () => {
    const connectionsRepository = createInMemoryConnectionsRepository();
    const collectionsRepository = createInMemoryCollectionsRepository();
    const col = await collectionsRepository.create('default', { name: 'c1' });
    const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
    const res = await connect(app, { collection_id: col.id, refresh_token: 'ya29.super-secret-refresh' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    // the token NEVER appears in the response
    expect(JSON.stringify(body)).not.toContain('super-secret');
    expect(body['provider_id']).toBe('google-drive');
    expect(body['workspace_id']).toBe('default');
    // it was persisted encrypted (the stored blob is not the plaintext)
    const stored = await connectionsRepository.get('default', body['id'] as string);
    expect(stored?.encrypted_credentials).not.toContain('super-secret');
    expect(stored?.credentials_iv).toBeTruthy();
  });

  it('connect rejects a missing refresh_token (422)', async () => {
    const app = createApp({ queue: makeFakeQueue() });
    const res = await connect(app, { collection_id: 'col_1' });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_refresh_token');
  });

  it('sync route enqueues a CONNECTOR_SYNC job for an existing connection', async () => {
    const connectionsRepository = createInMemoryConnectionsRepository();
    const collectionsRepository = createInMemoryCollectionsRepository();
    const col = await collectionsRepository.create('default', { name: 'c1' });
    const queue = makeFakeQueue();
    const app = createApp({ queue, connectionsRepository, collectionsRepository });
    const created = (await (await connect(app, { collection_id: col.id, refresh_token: 'r' })).json()) as { id: string };

    const res = await app.request(`/v1/connectors/${created.id}/sync`, { method: 'POST' });
    expect(res.status).toBe(202);
    // v9-M3 T0.1: the enqueue now carries an explicit third argument (SendOptions).
    expect(queue.send).toHaveBeenCalledWith(
      'connector_sync',
      { connection_id: created.id, workspace_id: 'default' },
      CONNECTOR_SYNC_SEND_OPTIONS,
    );
  });

  // v9-M3 T0.1 — `connector_sync` was the SOLE enqueue site in the repo passing no
  // SendOptions, so it inherited pg-boss's defaults (retryLimit: 2, retryDelay: 0):
  // three executions back-to-back with ZERO spacing. The attempt budget T3.2 declares
  // is a fiction while any job factor is emergent rather than declared.
  it('test_connector_sync_enqueue_declares_explicit_retry_options', async () => {
    const connectionsRepository = createInMemoryConnectionsRepository();
    const collectionsRepository = createInMemoryCollectionsRepository();
    const col = await collectionsRepository.create('default', { name: 'c1' });
    const queue = makeFakeQueue();
    const app = createApp({ queue, connectionsRepository, collectionsRepository });
    const created = (await (await connect(app, { collection_id: col.id, refresh_token: 'r' })).json()) as { id: string };

    await app.request(`/v1/connectors/${created.id}/sync`, { method: 'POST' });

    const sendMock = queue.send as unknown as { mock: { calls: unknown[][] } };
    const opts = sendMock.mock.calls[0]?.[2] as
      | { retryLimit?: number; retryDelay?: number; retryBackoff?: boolean }
      | undefined;
    expect(opts).toBeDefined();
    expect(opts?.retryBackoff).toBe(true);
    expect(opts?.retryDelay).toBeGreaterThan(0);
    expect(opts?.retryLimit).toBeTypeOf('number');
  });

  it('test_connector_sync_enqueue_never_inherits_zero_retry_delay', async () => {
    const connectionsRepository = createInMemoryConnectionsRepository();
    const collectionsRepository = createInMemoryCollectionsRepository();
    const col = await collectionsRepository.create('default', { name: 'c1' });
    const queue = makeFakeQueue();
    const app = createApp({ queue, connectionsRepository, collectionsRepository });
    const created = (await (await connect(app, { collection_id: col.id, refresh_token: 'r' })).json()) as { id: string };

    await app.request(`/v1/connectors/${created.id}/sync`, { method: 'POST' });

    const sendMock = queue.send as unknown as { mock: { calls: unknown[][] } };
    const opts = sendMock.mock.calls[0]?.[2] as { retryDelay?: number } | undefined;
    // pins the SPECIFIC pg-boss default (retryDelay: 0) this task exists to override.
    // `toBeTypeOf` first, so an ABSENT third argument fails here rather than passing
    // vacuously on `undefined !== 0`.
    expect(opts?.retryDelay).toBeTypeOf('number');
    expect(opts?.retryDelay).not.toBe(0);
  });

  it('sync route 404s for an unknown connection', async () => {
    const app = createApp({ queue: makeFakeQueue() });
    const res = await app.request('/v1/connectors/conn_nope/sync', { method: 'POST' });
    expect(res.status).toBe(404);
  });

  // HIGH-3 (review): both routes are rag:write — a read-only key MUST be 403 (CWE-441).
  it('connect + sync require rag:write — a read-only key is 403', async () => {
    const principals: Record<string, Principal> = {
      'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] },
      'k-write': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write'] },
    };
    const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
    const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });

    const readConnect = await app.request('/v1/connectors/google-drive/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' },
      body: JSON.stringify({ collection_id: 'c', refresh_token: 'r' }),
    });
    expect(readConnect.status).toBe(403);

    const readSync = await app.request('/v1/connectors/conn_x/sync', {
      method: 'POST',
      headers: { authorization: 'Bearer k-read' },
    });
    expect(readSync.status).toBe(403);

    // a write key is NOT scope-denied (403) — it proceeds (422/404 downstream, never 403)
    const writeConnect = await app.request('/v1/connectors/google-drive/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer k-write' },
      body: JSON.stringify({ collection_id: 'c', refresh_token: 'r' }),
    });
    expect(writeConnect.status).not.toBe(403);
  });

  // SEC-02 (review): the collection must belong to the caller's workspace.
  it('connect 404s when the collection does not belong to the workspace', async () => {
    const collectionsRepository = createInMemoryCollectionsRepository();
    const app = createApp({ queue: makeFakeQueue(), collectionsRepository });
    const res = await connect(app, { collection_id: 'col_not_mine', refresh_token: 'r' });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('collection_not_found');
  });

  // M13 T2.2 — Notion connect stores the long-lived token with a far-future expiry.
  it('notion connect stores a provider_id=notion connection with the token encrypted (no token in the response)', async () => {
    const connectionsRepository = createInMemoryConnectionsRepository();
    const collectionsRepository = createInMemoryCollectionsRepository();
    const col = await collectionsRepository.create('default', { name: 'c1' });
    const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
    const res = await app.request('/v1/connectors/notion/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: col.id, token: 'secret_notion-long-lived-token' }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(JSON.stringify(body)).not.toContain('long-lived-token');
    expect(body['provider_id']).toBe('notion');
    expect(body['workspace_id']).toBe('default');
    const stored = await connectionsRepository.get('default', body['id'] as string);
    expect(stored?.encrypted_credentials).not.toContain('long-lived-token');
    expect(stored?.credentials_iv).toBeTruthy();
  });

  it('notion connect rejects a missing token (422)', async () => {
    const app = createApp({ queue: makeFakeQueue() });
    const res = await app.request('/v1/connectors/notion/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_1' }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_token');
  });

  it('notion connect requires rag:write — a read-only key is 403', async () => {
    const principals: Record<string, Principal> = {
      'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] },
    };
    const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
    const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });
    const res = await app.request('/v1/connectors/notion/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' },
      body: JSON.stringify({ collection_id: 'c', token: 't' }),
    });
    expect(res.status).toBe(403);
  });

  // M14 T4.1 — Microsoft 365 connect stores the refresh_token encrypted, workspace-scoped.
  it('test_ms_connect_stores_encrypted_never_echoes_token', async () => {
    const connectionsRepository = createInMemoryConnectionsRepository();
    const collectionsRepository = createInMemoryCollectionsRepository();
    const col = await collectionsRepository.create('default', { name: 'c1' });
    const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
    const res = await app.request('/v1/connectors/microsoft-365/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: col.id, refresh_token: '0.AXsA-microsoft-secret-refresh' }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(JSON.stringify(body)).not.toContain('microsoft-secret');
    expect(body['provider_id']).toBe('microsoft-365');
    expect(body['workspace_id']).toBe('default');
    const stored = await connectionsRepository.get('default', body['id'] as string);
    expect(stored?.encrypted_credentials).not.toContain('microsoft-secret');
    expect(stored?.credentials_iv).toBeTruthy();
  });

  it('test_ms_connect_requires_rag_write', async () => {
    const principals: Record<string, Principal> = {
      'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] },
    };
    const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
    const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });
    const res = await app.request('/v1/connectors/microsoft-365/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' },
      body: JSON.stringify({ collection_id: 'c', refresh_token: 'r' }),
    });
    expect(res.status).toBe(403);
  });

  it('test_ms_connect_rejects_foreign_collection', async () => {
    const collectionsRepository = createInMemoryCollectionsRepository();
    const app = createApp({ queue: makeFakeQueue(), collectionsRepository });
    const res = await app.request('/v1/connectors/microsoft-365/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_not_mine', refresh_token: 'r' }),
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('collection_not_found');
  });

  it('test_ms_connect_rejects_missing_refresh_token (422)', async () => {
    const app = createApp({ queue: makeFakeQueue() });
    const res = await app.request('/v1/connectors/microsoft-365/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'c' }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_refresh_token');
  });

  // M15 T4.1 — Amazon S3 connect (non-OAuth) stores the static creds encrypted, workspace-scoped.
  it('test_s3_connect_stores_encrypted_never_echoes_secret', async () => {
    const connectionsRepository = createInMemoryConnectionsRepository();
    const collectionsRepository = createInMemoryCollectionsRepository();
    const col = await collectionsRepository.create('default', { name: 'c1' });
    const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
    const res = await app.request('/v1/connectors/s3/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: col.id,
        access_key_id: 'AKIAEXAMPLE',
        secret_access_key: 'wJalrXUtn-super-secret-key',
        region: 'us-east-1',
        bucket: 'my-docs',
        prefix: 'reports/',
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(JSON.stringify(body)).not.toContain('super-secret');
    expect(body['provider_id']).toBe('s3');
    expect(body['workspace_id']).toBe('default');
    const stored = await connectionsRepository.get('default', body['id'] as string);
    expect(stored?.encrypted_credentials).not.toContain('super-secret');
    expect(stored?.credentials_iv).toBeTruthy();
  });

  it('test_s3_connect_requires_rag_write', async () => {
    const principals: Record<string, Principal> = {
      'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] },
    };
    const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
    const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });
    const res = await app.request('/v1/connectors/s3/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' },
      body: JSON.stringify({ collection_id: 'c', access_key_id: 'a', secret_access_key: 's', region: 'r', bucket: 'b' }),
    });
    expect(res.status).toBe(403);
  });

  it('test_s3_connect_rejects_foreign_collection', async () => {
    const collectionsRepository = createInMemoryCollectionsRepository();
    const app = createApp({ queue: makeFakeQueue(), collectionsRepository });
    const res = await app.request('/v1/connectors/s3/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_not_mine', access_key_id: 'a', secret_access_key: 's', region: 'r', bucket: 'b' }),
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('collection_not_found');
  });

  it('test_s3_connect_rejects_missing_required_fields (422)', async () => {
    const app = createApp({ queue: makeFakeQueue() });
    // missing bucket + region
    const res = await app.request('/v1/connectors/s3/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'c', access_key_id: 'a', secret_access_key: 's' }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_s3_config');
  });

  it('test_s3_connect_fail_closed_without_vault (503)', async () => {
    const savedKey = process.env['CONNECTOR_VAULT_KEY'];
    delete process.env['CONNECTOR_VAULT_KEY'];
    try {
      const fakePool = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as unknown as Pool;
      const principals: Record<string, Principal> = {
        'k-write': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write'] },
      };
      const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
      const app = createApp({
        queue: makeFakeQueue(),
        pool: fakePool,
        authVerifier: verifier,
        connectionsRepository: createInMemoryConnectionsRepository(),
        collectionsRepository: createInMemoryCollectionsRepository(),
      });
      const res = await app.request('/v1/connectors/s3/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer k-write' },
        body: JSON.stringify({ collection_id: 'c', access_key_id: 'a', secret_access_key: 's', region: 'r', bucket: 'b' }),
      });
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe('connector_vault_unconfigured');
    } finally {
      if (savedKey !== undefined) process.env['CONNECTOR_VAULT_KEY'] = savedKey;
    }
  });

  it('test_ms_connect_fail_closed_without_vault (503)', async () => {
    // A pool present with NO CONNECTOR_VAULT_KEY → vault resolves undefined (fail-closed):
    // refuse to accept a credential rather than encrypt it under a predictable key.
    const savedKey = process.env['CONNECTOR_VAULT_KEY'];
    delete process.env['CONNECTOR_VAULT_KEY'];
    try {
      const fakePool = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as unknown as Pool;
      // A pool present flips auth to multi-tenant (fail-closed) — supply a write key
      // so the request reaches the vault guard (the subject under test) not a 401.
      const principals: Record<string, Principal> = {
        'k-write': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write'] },
      };
      const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
      const app = createApp({
        queue: makeFakeQueue(),
        pool: fakePool,
        authVerifier: verifier,
        connectionsRepository: createInMemoryConnectionsRepository(),
        collectionsRepository: createInMemoryCollectionsRepository(),
      });
      const res = await app.request('/v1/connectors/microsoft-365/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer k-write' },
        body: JSON.stringify({ collection_id: 'c', refresh_token: 'r' }),
      });
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe('connector_vault_unconfigured');
    } finally {
      if (savedKey !== undefined) process.env['CONNECTOR_VAULT_KEY'] = savedKey;
    }
  });

  // M16 T4.1 — Web-crawler connect (no credential): stores plaintext crawl config, vault-optional.
  it('test_web_connect_stores_plaintext_config_no_vault', async () => {
    const connectionsRepository = createInMemoryConnectionsRepository();
    const collectionsRepository = createInMemoryCollectionsRepository();
    const col = await collectionsRepository.create('default', { name: 'c1' });
    // NO vault key configured at all — the web route must NOT require one.
    // #144: environment DECLARED (`env: {}`) instead of MUTATED. Before: delete + restore
    // of `process.env` in a `finally`, which is global state, an anti-pattern per `testing.md § 6`.
    const app = createApp({ env: {}, queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
    const res = await app.request('/v1/connectors/web/connect', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ collection_id: col.id, seed_url: 'https://example.com/docs', max_depth: 3, max_pages: 100 }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body['provider_id']).toBe('web');
    expect(body['workspace_id']).toBe('default');
    const stored = await connectionsRepository.get('default', body['id'] as string);
    // the config is stored PLAINTEXT with empty iv/tag (no encryption, no vault)
    expect(stored?.credentials_iv).toBe('');
    expect(stored?.credentials_tag).toBe('');
    const cfg = JSON.parse(stored?.encrypted_credentials ?? '{}') as Record<string, unknown>;
    expect(cfg['seedUrl']).toBe('https://example.com/docs');
    expect(cfg['maxDepth']).toBe(3);
    expect(cfg['maxPages']).toBe(100);
  });

  it('test_web_connect_requires_rag_write', async () => {
    const principals: Record<string, Principal> = {
      'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] },
    };
    const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
    const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });
    const res = await app.request('/v1/connectors/web/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' },
      body: JSON.stringify({ collection_id: 'c', seed_url: 'https://example.com/' }),
    });
    expect(res.status).toBe(403);
  });

  it('test_web_connect_rejects_foreign_collection', async () => {
    const collectionsRepository = createInMemoryCollectionsRepository();
    const app = createApp({ env: {}, queue: makeFakeQueue(), collectionsRepository });
    const res = await app.request('/v1/connectors/web/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_not_mine', seed_url: 'https://example.com/' }),
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('collection_not_found');
  });

  it('test_web_connect_rejects_invalid_seed_url (422)', async () => {
    const app = createApp({ queue: makeFakeQueue() });
    // a non-http(s) scheme is rejected by the SSRF guard at the boundary
    const res = await app.request('/v1/connectors/web/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'c', seed_url: 'file:///etc/passwd' }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_seed_url');
  });

  it('test_web_connect_rejects_ssrf_seed (422 — private host blocked)', async () => {
    const app = createApp({ queue: makeFakeQueue() });
    // a seed whose host is a literal private/loopback IP is blocked (resolves to itself)
    const res = await app.request('/v1/connectors/web/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'c', seed_url: 'http://169.254.169.254/latest/meta-data/' }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_seed_url');
  });

  // M17 T4.1 — Slack connect (bot token, no-refresh — like Notion).
  it('test_slack_connect_stores_encrypted_never_echoes_token', async () => {
    const connectionsRepository = createInMemoryConnectionsRepository();
    const collectionsRepository = createInMemoryCollectionsRepository();
    const col = await collectionsRepository.create('default', { name: 'c1' });
    const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
    const res = await app.request('/v1/connectors/slack/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: col.id, bot_token: 'xoxb-super-secret-bot-token' }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(JSON.stringify(body)).not.toContain('super-secret');
    expect(body['provider_id']).toBe('slack');
    expect(body['workspace_id']).toBe('default');
    const stored = await connectionsRepository.get('default', body['id'] as string);
    expect(stored?.encrypted_credentials).not.toContain('super-secret');
    expect(stored?.credentials_iv).toBeTruthy();
  });

  it('test_slack_connect_requires_rag_write', async () => {
    const principals: Record<string, Principal> = {
      'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] },
    };
    const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
    const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });
    const res = await app.request('/v1/connectors/slack/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' },
      body: JSON.stringify({ collection_id: 'c', bot_token: 'xoxb-t' }),
    });
    expect(res.status).toBe(403);
  });

  it('test_slack_connect_rejects_foreign_collection', async () => {
    const collectionsRepository = createInMemoryCollectionsRepository();
    const app = createApp({ queue: makeFakeQueue(), collectionsRepository });
    const res = await app.request('/v1/connectors/slack/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_not_mine', bot_token: 'xoxb-t' }),
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe('collection_not_found');
  });

  it('test_slack_connect_rejects_missing_token (422)', async () => {
    const app = createApp({ queue: makeFakeQueue() });
    const res = await app.request('/v1/connectors/slack/connect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'c' }),
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_bot_token');
  });

  it('test_slack_connect_fail_closed_without_vault (503)', async () => {
    const savedKey = process.env['CONNECTOR_VAULT_KEY'];
    delete process.env['CONNECTOR_VAULT_KEY'];
    try {
      const fakePool = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as unknown as Pool;
      const principals: Record<string, Principal> = {
        'k-write': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write'] },
      };
      const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
      const app = createApp({
        queue: makeFakeQueue(), pool: fakePool, authVerifier: verifier,
        connectionsRepository: createInMemoryConnectionsRepository(),
        collectionsRepository: createInMemoryCollectionsRepository(),
      });
      const res = await app.request('/v1/connectors/slack/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer k-write' },
        body: JSON.stringify({ collection_id: 'c', bot_token: 'xoxb-real' }),
      });
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe('connector_vault_unconfigured');
    } finally {
      if (savedKey !== undefined) process.env['CONNECTOR_VAULT_KEY'] = savedKey;
    }
  });

  // M18 — the two Atlassian connect routes (confluence + jira) share the refresh-axis body.
  describe.each(['confluence', 'jira'] as const)('/v1/connectors/%s/connect (M18)', (provider) => {
    it('stores the encrypted refresh_token and never echoes it', async () => {
      const connectionsRepository = createInMemoryConnectionsRepository();
      const collectionsRepository = createInMemoryCollectionsRepository();
      const col = await collectionsRepository.create('default', { name: 'c1' });
      const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
      const res = await app.request(`/v1/connectors/${provider}/connect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ collection_id: col.id, refresh_token: 'atl-super-secret-refresh' }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(JSON.stringify(body)).not.toContain('super-secret');
      expect(body['provider_id']).toBe(provider);
      expect(body['workspace_id']).toBe('default');
      const stored = await connectionsRepository.get('default', body['id'] as string);
      expect(stored?.encrypted_credentials).not.toContain('super-secret');
      expect(stored?.credentials_iv).toBeTruthy();
    });

    it('requires rag:write (403 for a read key)', async () => {
      const principals: Record<string, Principal> = {
        'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] },
      };
      const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
      const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });
      const res = await app.request(`/v1/connectors/${provider}/connect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' },
        body: JSON.stringify({ collection_id: 'c', refresh_token: 'r' }),
      });
      expect(res.status).toBe(403);
    });

    it('rejects a foreign collection (404)', async () => {
      const collectionsRepository = createInMemoryCollectionsRepository();
      const app = createApp({ queue: makeFakeQueue(), collectionsRepository });
      const res = await app.request(`/v1/connectors/${provider}/connect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ collection_id: 'col_not_mine', refresh_token: 'r' }),
      });
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: string }).error).toBe('collection_not_found');
    });

    it('rejects a missing refresh_token (422)', async () => {
      const app = createApp({ queue: makeFakeQueue() });
      const res = await app.request(`/v1/connectors/${provider}/connect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ collection_id: 'c' }),
      });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_refresh_token');
    });

    it('fails closed without a vault (503)', async () => {
      const savedKey = process.env['CONNECTOR_VAULT_KEY'];
      delete process.env['CONNECTOR_VAULT_KEY'];
      try {
        const fakePool = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as unknown as Pool;
        const principals: Record<string, Principal> = {
          'k-write': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write'] },
        };
        const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
        const app = createApp({
          queue: makeFakeQueue(), pool: fakePool, authVerifier: verifier,
          connectionsRepository: createInMemoryConnectionsRepository(),
          collectionsRepository: createInMemoryCollectionsRepository(),
        });
        const res = await app.request(`/v1/connectors/${provider}/connect`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer k-write' },
          body: JSON.stringify({ collection_id: 'c', refresh_token: 'atl-real' }),
        });
        expect(res.status).toBe(503);
        expect(((await res.json()) as { error: string }).error).toBe('connector_vault_unconfigured');
      } finally {
        if (savedKey !== undefined) process.env['CONNECTOR_VAULT_KEY'] = savedKey;
      }
    });
  });

  // ROADMAP-v4 M0 — Dropbox connect route (OAuth2-refresh, same shape as Google Drive).
  describe('dropbox connect (v4 M0)', () => {
    async function dbxConnect(app: ReturnType<typeof createApp>, body: unknown): Promise<Response> {
      return app.request('/v1/connectors/dropbox/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    }

    it('test_dropbox_connect_persists_encrypted_and_returns_no_token', async () => {
      const connectionsRepository = createInMemoryConnectionsRepository();
      const collectionsRepository = createInMemoryCollectionsRepository();
      const col = await collectionsRepository.create('default', { name: 'c1' });
      const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
      const res = await dbxConnect(app, { collection_id: col.id, refresh_token: 'dbx-super-secret-refresh' });
      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(JSON.stringify(body)).not.toContain('super-secret'); // token never echoed
      expect(body['provider_id']).toBe('dropbox');
      expect(body['workspace_id']).toBe('default');
      const stored = await connectionsRepository.get('default', body['id'] as string);
      expect(stored?.encrypted_credentials).not.toContain('super-secret'); // encrypted at rest
    });

    it('test_dropbox_connect_missing_refresh_token_is_422', async () => {
      const app = createApp({ queue: makeFakeQueue() });
      const res = await dbxConnect(app, { collection_id: 'col_1' });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_refresh_token');
    });

    it('test_dropbox_connect_requires_write_scope', async () => {
      const principals: Record<string, Principal> = {
        'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] },
      };
      const verifier: AuthVerifier = {
        resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null),
        verify: (t) => Promise.resolve(t in principals),
      };
      const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });
      const res = await app.request('/v1/connectors/dropbox/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' },
        body: JSON.stringify({ collection_id: 'c', refresh_token: 'r' }),
      });
      expect(res.status).toBe(403);
    });

    it('test_dropbox_connect_fails_closed_without_vault_503', async () => {
      const savedKey = process.env['CONNECTOR_VAULT_KEY'];
      delete process.env['CONNECTOR_VAULT_KEY'];
      try {
        const fakePool = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as unknown as Pool;
        const principals: Record<string, Principal> = {
          'k-write': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write'] },
        };
        const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
        const app = createApp({
          queue: makeFakeQueue(), pool: fakePool, authVerifier: verifier,
          connectionsRepository: createInMemoryConnectionsRepository(),
          collectionsRepository: createInMemoryCollectionsRepository(),
        });
        const res = await app.request('/v1/connectors/dropbox/connect', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer k-write' },
          body: JSON.stringify({ collection_id: 'c', refresh_token: 'r' }),
        });
        expect(res.status).toBe(503);
        expect(((await res.json()) as { error: string }).error).toBe('connector_vault_unconfigured');
      } finally {
        if (savedKey !== undefined) process.env['CONNECTOR_VAULT_KEY'] = savedKey;
      }
    });
  });

  // ROADMAP-v4 M5 — Zendesk connect route (api-key axis: subdomain + email + api_token config blob).
  describe('zendesk connect (v4 M5)', () => {
    async function zc(app: ReturnType<typeof createApp>, body: unknown): Promise<Response> {
      return app.request('/v1/connectors/zendesk/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    }
    const ok = { subdomain: 'acme', email: 'a@b.c' };
    it('test_zendesk_connect_persists_encrypted_and_returns_no_token', async () => {
      const connectionsRepository = createInMemoryConnectionsRepository();
      const collectionsRepository = createInMemoryCollectionsRepository();
      const col = await collectionsRepository.create('default', { name: 'c1' });
      const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
      const res = await zc(app, { collection_id: col.id, api_token: 'zd_super_secret', ...ok });
      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(JSON.stringify(body)).not.toContain('super_secret');
      expect(body['provider_id']).toBe('zendesk');
      const stored = await connectionsRepository.get('default', body['id'] as string);
      expect(stored?.encrypted_credentials).not.toContain('super_secret');
    });
    it('test_zendesk_connect_missing_api_token_is_422', async () => {
      const res = await zc(createApp({ queue: makeFakeQueue() }), { collection_id: 'c', ...ok });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_api_token');
    });
    it('test_zendesk_connect_rejects_email_with_slash_422', async () => {
      const res = await zc(createApp({ queue: makeFakeQueue() }), { collection_id: 'c', subdomain: 'acme', email: 'user@d/admin', api_token: 't' });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_email');
    });
    // #321 — 50k '@' then a newline took 5.8 s on the old email check; the event loop is shared
    // by every tenant. The ceiling is far above the fixed time and far below the old one.
    it('test_zendesk_connect_rejects_long_hostile_email_quickly', async () => {
      const app = createApp({ queue: makeFakeQueue() });
      const started = performance.now();
      const res = await zc(app, { collection_id: 'c', subdomain: 'acme', email: `${'@'.repeat(50_000)}\n`, api_token: 't' });
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_email');
    });
    it('test_zendesk_connect_rejects_email_longer_than_254_chars', async () => {
      const email = `${'a'.repeat(64)}@${'b'.repeat(185)}.test`; // 255 chars
      const res = await zc(createApp({ queue: makeFakeQueue() }), { collection_id: 'c', subdomain: 'acme', email, api_token: 't' });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_email');
    });
    it('test_zendesk_connect_requires_write_scope', async () => {
      const principals: Record<string, Principal> = { 'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] } };
      const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
      const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });
      const res = await app.request('/v1/connectors/zendesk/connect', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' }, body: JSON.stringify({ collection_id: 'c', api_token: 't', ...ok }) });
      expect(res.status).toBe(403);
    });
    it('test_zendesk_connect_fails_closed_without_vault_503', async () => {
      const savedKey = process.env['CONNECTOR_VAULT_KEY'];
      delete process.env['CONNECTOR_VAULT_KEY'];
      try {
        const fakePool = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as unknown as Pool;
        const principals: Record<string, Principal> = { 'k-write': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write'] } };
        const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
        const app = createApp({ queue: makeFakeQueue(), pool: fakePool, authVerifier: verifier, connectionsRepository: createInMemoryConnectionsRepository(), collectionsRepository: createInMemoryCollectionsRepository() });
        const res = await app.request('/v1/connectors/zendesk/connect', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer k-write' }, body: JSON.stringify({ collection_id: 'c', api_token: 't', ...ok }) });
        expect(res.status).toBe(503);
      } finally { if (savedKey !== undefined) process.env['CONNECTOR_VAULT_KEY'] = savedKey; }
    });
  });

  // ROADMAP-v4 M4 — Box connect route (OAuth2-refresh, same shape as Dropbox).
  describe('box connect (v4 M4)', () => {
    async function bxc(app: ReturnType<typeof createApp>, body: unknown): Promise<Response> {
      return app.request('/v1/connectors/box/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    }
    it('test_box_connect_persists_encrypted_and_returns_no_token', async () => {
      const connectionsRepository = createInMemoryConnectionsRepository();
      const collectionsRepository = createInMemoryCollectionsRepository();
      const col = await collectionsRepository.create('default', { name: 'c1' });
      const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
      const res = await bxc(app, { collection_id: col.id, refresh_token: 'box_super_secret' });
      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(JSON.stringify(body)).not.toContain('super_secret');
      expect(body['provider_id']).toBe('box');
      const stored = await connectionsRepository.get('default', body['id'] as string);
      expect(stored?.encrypted_credentials).not.toContain('super_secret');
    });
    it('test_box_connect_missing_refresh_token_is_422', async () => {
      const res = await bxc(createApp({ queue: makeFakeQueue() }), { collection_id: 'c' });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_refresh_token');
    });
    it('test_box_connect_requires_write_scope', async () => {
      const principals: Record<string, Principal> = { 'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] } };
      const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
      const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });
      const res = await app.request('/v1/connectors/box/connect', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' }, body: JSON.stringify({ collection_id: 'c', refresh_token: 'r' }) });
      expect(res.status).toBe(403);
    });
    it('test_box_connect_fails_closed_without_vault_503', async () => {
      const savedKey = process.env['CONNECTOR_VAULT_KEY'];
      delete process.env['CONNECTOR_VAULT_KEY'];
      try {
        const fakePool = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as unknown as Pool;
        const principals: Record<string, Principal> = { 'k-write': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write'] } };
        const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
        const app = createApp({ queue: makeFakeQueue(), pool: fakePool, authVerifier: verifier, connectionsRepository: createInMemoryConnectionsRepository(), collectionsRepository: createInMemoryCollectionsRepository() });
        const res = await app.request('/v1/connectors/box/connect', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer k-write' }, body: JSON.stringify({ collection_id: 'c', refresh_token: 'r' }) });
        expect(res.status).toBe(503);
      } finally { if (savedKey !== undefined) process.env['CONNECTOR_VAULT_KEY'] = savedKey; }
    });
  });

  // ROADMAP-v4 M3 — Salesforce connect route (config axis: refresh_token + instance_url + object + fields).
  describe('salesforce connect (v4 M3)', () => {
    async function sfConnect(app: ReturnType<typeof createApp>, body: unknown): Promise<Response> {
      return app.request('/v1/connectors/salesforce/connect', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
    }
    const ok = { instance_url: 'https://x.my.salesforce.com', object: 'Case', fields: ['Subject'] };

    it('test_salesforce_connect_persists_encrypted_and_returns_no_token', async () => {
      const connectionsRepository = createInMemoryConnectionsRepository();
      const collectionsRepository = createInMemoryCollectionsRepository();
      const col = await collectionsRepository.create('default', { name: 'c1' });
      const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
      const res = await sfConnect(app, { collection_id: col.id, refresh_token: 'sf_super_secret', ...ok });
      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(JSON.stringify(body)).not.toContain('super_secret');
      expect(body['provider_id']).toBe('salesforce');
      const stored = await connectionsRepository.get('default', body['id'] as string);
      expect(stored?.encrypted_credentials).not.toContain('super_secret');
    });

    it('refuses an address that is not of Salesforce', async () => {
      const app = createApp({ queue: makeFakeQueue(), connectorVaultKey: randomBytes(32).toString('hex') });
      const res = await sfConnect(app, { collection_id: 'c', refresh_token: 'r', instance_url: 'https://evil.example', object: 'Case', fields: ['Subject'] });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_instance_url');
    });

    it('test_salesforce_connect_missing_instance_url_is_422', async () => {
      const app = createApp({ queue: makeFakeQueue() });
      const res = await sfConnect(app, { collection_id: 'c', refresh_token: 'r', object: 'Case', fields: ['Subject'] });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_instance_url');
    });

    it('test_salesforce_connect_rejects_injection_in_object_or_fields_422', async () => {
      const app = createApp({ queue: makeFakeQueue() });
      const res = await sfConnect(app, { collection_id: 'c', refresh_token: 'r', instance_url: 'https://x.my.salesforce.com', object: "Case WHERE Id != ''", fields: ['Subject'] });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_object');
    });

    it('test_salesforce_connect_requires_write_scope', async () => {
      const principals: Record<string, Principal> = { 'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] } };
      const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
      const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });
      const res = await app.request('/v1/connectors/salesforce/connect', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' },
        body: JSON.stringify({ collection_id: 'c', refresh_token: 'r', ...ok }),
      });
      expect(res.status).toBe(403);
    });

    it('test_salesforce_connect_fails_closed_without_vault_503', async () => {
      const savedKey = process.env['CONNECTOR_VAULT_KEY'];
      delete process.env['CONNECTOR_VAULT_KEY'];
      try {
        const fakePool = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as unknown as Pool;
        const principals: Record<string, Principal> = { 'k-write': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write'] } };
        const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
        const app = createApp({ queue: makeFakeQueue(), pool: fakePool, authVerifier: verifier, connectionsRepository: createInMemoryConnectionsRepository(), collectionsRepository: createInMemoryCollectionsRepository() });
        const res = await app.request('/v1/connectors/salesforce/connect', {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer k-write' },
          body: JSON.stringify({ collection_id: 'c', refresh_token: 'r', ...ok }),
        });
        expect(res.status).toBe(503);
      } finally {
        if (savedKey !== undefined) process.env['CONNECTOR_VAULT_KEY'] = savedKey;
      }
    });
  });

  // ROADMAP-v4 M2 — GitHub connect route (api-key axis: token + repos config blob).
  describe('github connect (v4 M2)', () => {
    async function ghConnect(app: ReturnType<typeof createApp>, body: unknown): Promise<Response> {
      return app.request('/v1/connectors/github/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    }

    it('test_github_connect_persists_encrypted_and_returns_no_token', async () => {
      const connectionsRepository = createInMemoryConnectionsRepository();
      const collectionsRepository = createInMemoryCollectionsRepository();
      const col = await collectionsRepository.create('default', { name: 'c1' });
      const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
      const res = await ghConnect(app, { collection_id: col.id, token: 'ghp_super_secret', repos: ['o/r'] });
      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(JSON.stringify(body)).not.toContain('super_secret');
      expect(body['provider_id']).toBe('github');
      const stored = await connectionsRepository.get('default', body['id'] as string);
      expect(stored?.encrypted_credentials).not.toContain('super_secret');
    });

    it('test_github_connect_missing_token_is_422', async () => {
      const app = createApp({ queue: makeFakeQueue() });
      const res = await ghConnect(app, { collection_id: 'col_1', repos: ['o/r'] });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_token');
    });

    it('test_github_connect_missing_repos_is_422', async () => {
      const app = createApp({ queue: makeFakeQueue() });
      const res = await ghConnect(app, { collection_id: 'col_1', token: 't', repos: [] });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_repos');
    });

    it('test_github_connect_requires_write_scope', async () => {
      const principals: Record<string, Principal> = {
        'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] },
      };
      const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
      const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });
      const res = await app.request('/v1/connectors/github/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' },
        body: JSON.stringify({ collection_id: 'c', token: 't', repos: ['o/r'] }),
      });
      expect(res.status).toBe(403);
    });

    it('test_github_connect_fails_closed_without_vault_503', async () => {
      const savedKey = process.env['CONNECTOR_VAULT_KEY'];
      delete process.env['CONNECTOR_VAULT_KEY'];
      try {
        const fakePool = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as unknown as Pool;
        const principals: Record<string, Principal> = {
          'k-write': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write'] },
        };
        const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
        const app = createApp({
          queue: makeFakeQueue(), pool: fakePool, authVerifier: verifier,
          connectionsRepository: createInMemoryConnectionsRepository(),
          collectionsRepository: createInMemoryCollectionsRepository(),
        });
        const res = await app.request('/v1/connectors/github/connect', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer k-write' },
          body: JSON.stringify({ collection_id: 'c', token: 't', repos: ['o/r'] }),
        });
        expect(res.status).toBe(503);
      } finally {
        if (savedKey !== undefined) process.env['CONNECTOR_VAULT_KEY'] = savedKey;
      }
    });
  });

  // ROADMAP-v4 M1 — Gmail connect route (Google OAuth2-refresh, same shape as Dropbox).
  describe('gmail connect (v4 M1)', () => {
    async function gmConnect(app: ReturnType<typeof createApp>, body: unknown): Promise<Response> {
      return app.request('/v1/connectors/gmail/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    }

    it('test_gmail_connect_persists_encrypted_and_returns_no_token', async () => {
      const connectionsRepository = createInMemoryConnectionsRepository();
      const collectionsRepository = createInMemoryCollectionsRepository();
      const col = await collectionsRepository.create('default', { name: 'c1' });
      const app = createApp({ queue: makeFakeQueue(), connectionsRepository, collectionsRepository });
      const res = await gmConnect(app, { collection_id: col.id, refresh_token: 'gmail-super-secret-refresh' });
      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(JSON.stringify(body)).not.toContain('super-secret');
      expect(body['provider_id']).toBe('gmail');
      const stored = await connectionsRepository.get('default', body['id'] as string);
      expect(stored?.encrypted_credentials).not.toContain('super-secret');
    });

    it('test_gmail_connect_missing_refresh_token_is_422', async () => {
      const app = createApp({ queue: makeFakeQueue() });
      const res = await gmConnect(app, { collection_id: 'col_1' });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe('invalid_refresh_token');
    });

    it('test_gmail_connect_requires_write_scope', async () => {
      const principals: Record<string, Principal> = {
        'k-read': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read'] },
      };
      const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
      const app = createApp({ queue: makeFakeQueue(), authVerifier: verifier });
      const res = await app.request('/v1/connectors/gmail/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer k-read' },
        body: JSON.stringify({ collection_id: 'c', refresh_token: 'r' }),
      });
      expect(res.status).toBe(403);
    });

    it('test_gmail_connect_fails_closed_without_vault_503', async () => {
      const savedKey = process.env['CONNECTOR_VAULT_KEY'];
      delete process.env['CONNECTOR_VAULT_KEY'];
      try {
        const fakePool = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as unknown as Pool;
        const principals: Record<string, Principal> = {
          'k-write': { workspaceId: 'default', userId: 'u', role: 'member', scopes: ['rag:read', 'rag:write'] },
        };
        const verifier: AuthVerifier = { resolvePrincipal: (t) => Promise.resolve(principals[t] ?? null), verify: (t) => Promise.resolve(t in principals) };
        const app = createApp({
          queue: makeFakeQueue(), pool: fakePool, authVerifier: verifier,
          connectionsRepository: createInMemoryConnectionsRepository(),
          collectionsRepository: createInMemoryCollectionsRepository(),
        });
        const res = await app.request('/v1/connectors/gmail/connect', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer k-write' },
          body: JSON.stringify({ collection_id: 'c', refresh_token: 'r' }),
        });
        expect(res.status).toBe(503);
        expect(((await res.json()) as { error: string }).error).toBe('connector_vault_unconfigured');
      } finally {
        if (savedKey !== undefined) process.env['CONNECTOR_VAULT_KEY'] = savedKey;
      }
    });
  });

});
