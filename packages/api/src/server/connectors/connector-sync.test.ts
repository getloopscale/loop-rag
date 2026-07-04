/**
 * M12 connector-foundation (T4.2) — connector sync tests (hermetic).
 * Real vault + in-memory repos + fake token service + fake DriveClient.
 */
import { randomBytes } from 'node:crypto';

import type PgBoss from 'pg-boss';

import { describe, expect, it, vi } from 'vitest';

import { createInMemoryConnectionsRepository } from '../store/connections-store.js';
import { createInMemoryDocumentsRepository } from '../store/documents-store.js';

import { syncConnection, type ConnectorSyncDeps } from './connector-sync.js';
import { createCredentialVault } from './credential-vault.js';
import { createGoogleDriveConnector, type DriveClient, type DriveChange, type DriveFile } from './google-drive-connector.js';
import type { DeltaResult, DriveDescriptor, Microsoft365Client } from './microsoft365-client.js';
import { createMicrosoft365Connector } from './microsoft365-connector.js';
import { createNotionConnector } from './notion-connector.js';
import type { NotionBlockChildren, NotionClient, NotionSearchResult } from './notion-client.js';
import type { OAuthCredential, OAuthTokenService } from './oauth-token-service.js';

const WS = 'ws_a';
const COL = 'col_1';
const vault = createCredentialVault(randomBytes(32));

function fakeTokenService(): OAuthTokenService {
  return { resolveAccessToken: vi.fn(async (): Promise<{ accessToken: string }> => ({ accessToken: 'at-1' })) };
}

function fakeDrive(over: Partial<DriveClient> = {}): DriveClient {
  return {
    listFiles: vi.fn(async () => [] as DriveFile[]),
    getStartPageToken: vi.fn(async () => 'cur-1'),
    listChanges: vi.fn(async () => ({ changes: [] as DriveChange[], newStartPageToken: 'cur-2' })),
    exportText: vi.fn(async (id: string) => `content-of-${id}`),
    ...over,
  };
}

async function seedConnection(
  connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>,
): Promise<string> {
  const cred: OAuthCredential = { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 };
  const enc = vault.encrypt(JSON.stringify(cred));
  const conn = await connectionsRepo.create(WS, {
    collection_id: COL,
    provider_id: 'google-drive',
    encrypted_credentials: enc.ciphertext,
    credentials_iv: enc.iv,
    credentials_tag: enc.tag,
  });
  return conn.id;
}

function deps(
  over: Partial<ConnectorSyncDeps> = {},
  tokenSvc: OAuthTokenService = fakeTokenService(),
): {
  d: ConnectorSyncDeps;
  connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>;
  documentsRepo: ReturnType<typeof createInMemoryDocumentsRepository>;
  tokenSvc: OAuthTokenService;
} {
  const connectionsRepo = createInMemoryConnectionsRepository();
  const documentsRepo = createInMemoryDocumentsRepository();
  const d: ConnectorSyncDeps = {
    connectionsRepo,
    documentsRepo,
    vault,
    // M14 (ADR-3): tokenService is a per-provider factory; the fake returns one instance.
    tokenService: () => tokenSvc,
    connectorFactory: (): ReturnType<typeof createGoogleDriveConnector> => createGoogleDriveConnector(fakeDrive()),
    ...over,
  };
  return { d, connectionsRepo, documentsRepo, tokenSvc };
}

describe('connector-sync (M12 T4.2)', () => {
  it('ingests each discovered file via resolveIngest with external_id = fileId', async () => {
    const drive = fakeDrive({
      listFiles: vi.fn(async () => [
        { id: 'f1', name: 'a', mimeType: 'text/plain' },
        { id: 'f2', name: 'b', mimeType: 'text/plain' },
      ]),
    });
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createGoogleDriveConnector(drive) });
    const id = await seedConnection(connectionsRepo);

    const res = await syncConnection(d, WS, id);
    expect(res.ingested).toBe(2);
    expect(await documentsRepo.checkExternalId(WS, COL, 'f1')).toBeDefined();
    expect(await documentsRepo.checkExternalId(WS, COL, 'f2')).toBeDefined();
  });

  it('a re-sync of an unchanged file is a no-op; a changed file bumps the version', async () => {
    // first sync
    const drive1 = fakeDrive({
      listFiles: vi.fn(async () => [{ id: 'f1', name: 'a', mimeType: 'text/plain' }]),
      exportText: vi.fn(async () => 'v1'),
    });
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createGoogleDriveConnector(drive1) });
    const id = await seedConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    const v1 = await documentsRepo.checkExternalId(WS, COL, 'f1');
    expect(v1?.version).toBe(1);

    // second sync: incremental, same file with CHANGED content → bump
    const drive2 = fakeDrive({
      listChanges: vi.fn(async () => ({
        changes: [{ fileId: 'f1', removed: false, file: { id: 'f1', name: 'a', mimeType: 'text/plain' } }],
        newStartPageToken: 'cur-3',
      })),
      exportText: vi.fn(async () => 'v2 CHANGED'),
    });
    const res = await syncConnection({ ...d, connectorFactory: () => createGoogleDriveConnector(drive2) }, WS, id);
    expect(res.bumped).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, 'f1'))?.version).toBe(2);
  });

  it('a removed Drive source deletes the theo-rag document', async () => {
    const drive1 = fakeDrive({ listFiles: vi.fn(async () => [{ id: 'f1', name: 'a', mimeType: 'text/plain' }]) });
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createGoogleDriveConnector(drive1) });
    const id = await seedConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    const doc = await documentsRepo.checkExternalId(WS, COL, 'f1');
    expect(doc).toBeDefined();

    const drive2 = fakeDrive({
      listChanges: vi.fn(async () => ({ changes: [{ fileId: 'f1', removed: true }], newStartPageToken: 'cur-9' })),
    });
    const res = await syncConnection({ ...d, connectorFactory: () => createGoogleDriveConnector(drive2) }, WS, id);
    expect(res.deleted).toBe(1);
    expect(await documentsRepo.get(WS, doc!.id)).toBeUndefined();
  });

  it('advances the cursor only on a successful run', async () => {
    const drive = fakeDrive({ getStartPageToken: vi.fn(async () => 'cursor-42') });
    const { d, connectionsRepo } = deps({ connectorFactory: () => createGoogleDriveConnector(drive) });
    const id = await seedConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    expect((await connectionsRepo.get(WS, id))?.cursor).toBe('cursor-42');
  });

  it('is single-flight per connection (a concurrent job is skipped) — concurrent test / atomic-counter invariant', async () => {
    const { d, connectionsRepo } = deps();
    const id = await seedConnection(connectionsRepo);
    // simulate an in-flight sync by forcing the status guard
    await connectionsRepo.updateStatus(WS, id, 'syncing');
    const res = await syncConnection(d, WS, id);
    expect(res.skipped).toBe(true);
  });

  it('EC-1: a revoked/expired connection is SKIPPED at entry (no re-attempt loop)', async () => {
    const { d, connectionsRepo, tokenSvc } = deps();
    const id = await seedConnection(connectionsRepo);
    await connectionsRepo.updateStatus(WS, id, 'revoked');
    const res = await syncConnection(d, WS, id);
    expect(res.skipped).toBe(true);
    // it never re-attempted the token refresh (fail-closed)
    expect(tokenSvc.resolveAccessToken).not.toHaveBeenCalled();
    // status stays revoked (no flip back to syncing/active)
    expect((await connectionsRepo.get(WS, id))?.status).toBe('revoked');
  });

  it('EC-2: processes sources file-by-file (fetch → ingest incrementally, bounds memory)', async () => {
    const order: string[] = [];
    const drive = fakeDrive({
      listFiles: vi.fn(async () => [
        { id: 'f1', name: 'a', mimeType: 'text/plain' },
        { id: 'f2', name: 'b', mimeType: 'text/plain' },
      ]),
      exportText: vi.fn(async (id: string) => {
        order.push(`fetch:${id}`);
        return `c-${id}`;
      }),
    });
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createGoogleDriveConnector(drive) });
    const connId = await seedConnection(connectionsRepo);
    // spy the ingest boundary to prove interleaving (fetch f1 → ingest f1 → fetch f2)
    const origCreate = documentsRepo.create.bind(documentsRepo);
    const spied: typeof documentsRepo.create = (ws, input) => {
      order.push(`ingest:${input.external_id ?? ''}`);
      return origCreate(ws, input);
    };
    documentsRepo.create = spied;

    await syncConnection(d, WS, connId);
    // interleaved (streaming), NOT batched (fetch:f1, ingest:f1, fetch:f2, ingest:f2)
    expect(order).toEqual(['fetch:f1', 'ingest:f1', 'fetch:f2', 'ingest:f2']);
  });

  it('enqueue pillar: a synced document is enqueued for chunking/embedding (INGEST_DOCUMENT)', async () => {
    const drive = fakeDrive({ listFiles: vi.fn(async () => [{ id: 'f1', name: 'a', mimeType: 'text/plain' }]) });
    const queue = { send: vi.fn(async () => 'job-1') } as unknown as PgBoss;
    const { d, connectionsRepo } = deps({ connectorFactory: () => createGoogleDriveConnector(drive), queue });
    const id = await seedConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    // the sync enqueued the ingest job so the worker chunks + embeds the synced doc
    expect((queue.send as ReturnType<typeof vi.fn>).mock.calls.some((c) => c[0] === 'ingest_document')).toBe(true);
  });

  it('T3.1 — a Notion sync ingests each page via resolveIngest with external_id = page id (framework reuse)', async () => {
    // A fake NotionClient → the real NotionConnector, dispatched through connectorFactory
    // by provider_id='notion'. Proves the M12 sync runs a second provider unchanged.
    const notionClient: NotionClient = {
      search: vi.fn(async (): Promise<NotionSearchResult> => ({
        pages: [
          { id: 'notion-page-1', title: 'Doc One', lastEditedTime: '2026-07-03T10:00:00Z', archived: false },
          { id: 'notion-page-2', title: 'Doc Two', lastEditedTime: '2026-07-02T10:00:00Z', archived: false },
        ],
        nextCursor: null,
        hasMore: false,
      })),
      // Distinct content per page so the M11 sha256 no-op (content-addressed dedup)
      // does not collapse the two into one — each page is a distinct document.
      listBlockChildren: vi.fn(async (blockId: string): Promise<NotionBlockChildren> => ({
        blocks: [{ id: `b-${blockId}`, type: 'paragraph', text: `body of ${blockId}`, hasChildren: false }],
        nextCursor: null,
        hasMore: false,
      })),
    };
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    const cred: OAuthCredential = { accessToken: 'notion-tok', refreshToken: '', expiresAt: Number.MAX_SAFE_INTEGER };
    const enc = vault.encrypt(JSON.stringify(cred));
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL,
      provider_id: 'notion',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });
    const d: ConnectorSyncDeps = {
      connectionsRepo,
      documentsRepo,
      vault,
      tokenService: () => fakeTokenService(),
      connectorFactory: (providerId) =>
        providerId === 'notion' ? createNotionConnector(notionClient) : createGoogleDriveConnector(fakeDrive()),
    };

    const res = await syncConnection(d, WS, conn.id);
    expect(res.ingested).toBe(2);
    // external_id is the Notion page id (the M11 re-ingest primitive, reused)
    expect(await documentsRepo.checkExternalId(WS, COL, 'notion-page-1')).toBeDefined();
    expect(await documentsRepo.checkExternalId(WS, COL, 'notion-page-2')).toBeDefined();
  });

  it('T3.1/SEC — a Notion API failure (401/5xx) during discover fail-closes the connection (status=error, cursor NOT advanced)', async () => {
    const { NotionApiError } = await import('./notion-client.js');
    // A connector whose discover throws a typed Notion error (revoked/invalid token).
    const failingNotion = {
      providerId: 'notion',
      discover: vi.fn(async () => {
        throw new NotionApiError('Notion API error (401)', 401);
      }),
      fetch: vi.fn(),
    };
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    const cred: OAuthCredential = { accessToken: 'notion-tok', refreshToken: '', expiresAt: Number.MAX_SAFE_INTEGER };
    const enc = vault.encrypt(JSON.stringify(cred));
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 'notion',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });
    const d: ConnectorSyncDeps = {
      connectionsRepo, documentsRepo, vault, tokenService: () => fakeTokenService(),
      connectorFactory: () => failingNotion,
    };

    // fail-closed: the sync surfaces the typed error (never swallowed).
    await expect(syncConnection(d, WS, conn.id)).rejects.toBeInstanceOf(NotionApiError);
    const after = await connectionsRepo.get(WS, conn.id);
    expect(after?.status).toBe('error'); // flipped to a fail-closed status
    expect(after?.cursor).toBeNull(); // cursor NOT advanced on failure
  });

  it('a revoked refresh_token flips the connection status (fail-closed, no retry)', async () => {
    const { OAuthRevokedError } = await import('./oauth-token-service.js');
    const revokingTokenService: OAuthTokenService = {
      resolveAccessToken: vi.fn(async () => {
        throw new OAuthRevokedError('invalid_grant', 'revoked');
      }),
    };
    const { d, connectionsRepo } = deps({}, revokingTokenService);
    const id = await seedConnection(connectionsRepo);
    const res = await syncConnection(d, WS, id);
    expect(res.status).toBe('revoked');
    expect((await connectionsRepo.get(WS, id))?.status).toBe('revoked');
  });

  it('M14 (ADR-3): resolves the access token via the PER-PROVIDER token service factory', async () => {
    const googleSvc: OAuthTokenService = { resolveAccessToken: vi.fn(async () => ({ accessToken: 'g' })) };
    const msSvc: OAuthTokenService = { resolveAccessToken: vi.fn(async () => ({ accessToken: 'm' })) };
    const tokenServiceFor = vi.fn((providerId: string) => (providerId === 'microsoft-365' ? msSvc : googleSvc));
    const { d, connectionsRepo } = deps({ tokenService: tokenServiceFor });
    // seed a microsoft-365 connection
    const cred: OAuthCredential = { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 };
    const enc = vault.encrypt(JSON.stringify(cred));
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 'microsoft-365',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });
    await syncConnection({ ...d, connectorFactory: () => createGoogleDriveConnector(fakeDrive()) }, WS, conn.id);
    expect(tokenServiceFor).toHaveBeenCalledWith('microsoft-365');
    expect(msSvc.resolveAccessToken).toHaveBeenCalled();
    expect(googleSvc.resolveAccessToken).not.toHaveBeenCalled();
  });

  it('T5.1 — a Microsoft 365 sync ingests a driveItem by external_id "{driveId}:{itemId}"; unchanged=no-op, changed=bump, deleted=delete, cursor advances (framework reuse)', async () => {
    const TXT = 'text/plain';
    const EXTERNAL_ID = 'd1:i1';
    // Build a fake Microsoft365Client whose delta + downloadContent are scripted per sync.
    const msClient = (delta: Microsoft365Client['delta'], body: string): Microsoft365Client => ({
      listDrives: vi.fn(async (): Promise<DriveDescriptor[]> => [{ id: 'd1', name: 'OneDrive' }]),
      delta,
      downloadContent: vi.fn(async () => Buffer.from(body)),
    });

    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    const cred: OAuthCredential = { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 };
    const enc = vault.encrypt(JSON.stringify(cred));
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 'microsoft-365',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });
    const baseDeps = (client: Microsoft365Client): ConnectorSyncDeps => ({
      connectionsRepo, documentsRepo, vault, tokenService: () => fakeTokenService(),
      connectorFactory: (providerId) =>
        providerId === 'microsoft-365'
          ? createMicrosoft365Connector(client, { sleep: async (): Promise<void> => undefined })
          : createGoogleDriveConnector(fakeDrive()),
    });

    // 1) First sync: one docx item → ingested by composite external_id; cursor advances to the JSON delta map.
    const delta1 = vi.fn(async (): Promise<DeltaResult> => ({
      items: [{ id: 'i1', name: 'a.txt', file: { mimeType: TXT } }],
      deltaLink: 'link-d1-v1',
    }));
    const res1 = await syncConnection(baseDeps(msClient(delta1, 'v1 body')), WS, conn.id);
    expect(res1.ingested).toBe(1);
    const doc = await documentsRepo.checkExternalId(WS, COL, EXTERNAL_ID);
    expect(doc?.version).toBe(1);
    expect(JSON.parse((await connectionsRepo.get(WS, conn.id))?.cursor ?? '{}')).toEqual({ d1: 'link-d1-v1' });

    // 2) Unchanged re-sync (same content) → no-op (M11 content-addressed dedup).
    const delta2 = vi.fn(async (): Promise<DeltaResult> => ({
      items: [{ id: 'i1', name: 'a.txt', file: { mimeType: TXT } }],
      deltaLink: 'link-d1-v2',
    }));
    const res2 = await syncConnection(baseDeps(msClient(delta2, 'v1 body')), WS, conn.id);
    expect(res2.bumped).toBe(0);
    expect((await documentsRepo.checkExternalId(WS, COL, EXTERNAL_ID))?.version).toBe(1);

    // 3) Changed content → version bump.
    const delta3 = vi.fn(async (): Promise<DeltaResult> => ({
      items: [{ id: 'i1', name: 'a.txt', file: { mimeType: TXT } }],
      deltaLink: 'link-d1-v3',
    }));
    const res3 = await syncConnection(baseDeps(msClient(delta3, 'v2 CHANGED body')), WS, conn.id);
    expect(res3.bumped).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, EXTERNAL_ID))?.version).toBe(2);

    // 4) A `deleted` tombstone → the theo-rag document is deleted.
    const delta4 = vi.fn(async (): Promise<DeltaResult> => ({
      items: [{ id: 'i1', name: '', deleted: { state: 'deleted' } }],
      deltaLink: 'link-d1-v4',
    }));
    const res4 = await syncConnection(baseDeps(msClient(delta4, '')), WS, conn.id);
    expect(res4.deleted).toBe(1);
    expect(await documentsRepo.checkExternalId(WS, COL, EXTERNAL_ID)).toBeUndefined();
  });
});
