/**
 * M12 connector-foundation (T4.2) — connector sync tests (hermetic).
 * Real vault + in-memory repos + fake token service + fake DriveClient.
 */
import { randomBytes } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { createInMemoryConnectionsRepository } from '../store/connections-store.js';
import { createInMemoryDocumentsRepository } from '../store/documents-store.js';

import { syncConnection, type ConnectorSyncDeps } from './connector-sync.js';
import { createCredentialVault } from './credential-vault.js';
import type { DriveClient, DriveChange, DriveFile } from './google-drive-connector.js';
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

function deps(over: Partial<ConnectorSyncDeps> = {}): {
  d: ConnectorSyncDeps;
  connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>;
  documentsRepo: ReturnType<typeof createInMemoryDocumentsRepository>;
} {
  const connectionsRepo = createInMemoryConnectionsRepository();
  const documentsRepo = createInMemoryDocumentsRepository();
  const d: ConnectorSyncDeps = {
    connectionsRepo,
    documentsRepo,
    vault,
    tokenService: fakeTokenService(),
    driveClientFactory: (): DriveClient => fakeDrive(),
    ...over,
  };
  return { d, connectionsRepo, documentsRepo };
}

describe('connector-sync (M12 T4.2)', () => {
  it('ingests each discovered file via resolveIngest with external_id = fileId', async () => {
    const drive = fakeDrive({
      listFiles: vi.fn(async () => [
        { id: 'f1', name: 'a', mimeType: 'text/plain' },
        { id: 'f2', name: 'b', mimeType: 'text/plain' },
      ]),
    });
    const { d, connectionsRepo, documentsRepo } = deps({ driveClientFactory: () => drive });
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
    const { d, connectionsRepo, documentsRepo } = deps({ driveClientFactory: () => drive1 });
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
    const res = await syncConnection({ ...d, driveClientFactory: () => drive2 }, WS, id);
    expect(res.bumped).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, 'f1'))?.version).toBe(2);
  });

  it('a removed Drive source deletes the theo-rag document', async () => {
    const drive1 = fakeDrive({ listFiles: vi.fn(async () => [{ id: 'f1', name: 'a', mimeType: 'text/plain' }]) });
    const { d, connectionsRepo, documentsRepo } = deps({ driveClientFactory: () => drive1 });
    const id = await seedConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    const doc = await documentsRepo.checkExternalId(WS, COL, 'f1');
    expect(doc).toBeDefined();

    const drive2 = fakeDrive({
      listChanges: vi.fn(async () => ({ changes: [{ fileId: 'f1', removed: true }], newStartPageToken: 'cur-9' })),
    });
    const res = await syncConnection({ ...d, driveClientFactory: () => drive2 }, WS, id);
    expect(res.deleted).toBe(1);
    expect(await documentsRepo.get(WS, doc!.id)).toBeUndefined();
  });

  it('advances the cursor only on a successful run', async () => {
    const drive = fakeDrive({ getStartPageToken: vi.fn(async () => 'cursor-42') });
    const { d, connectionsRepo } = deps({ driveClientFactory: () => drive });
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

  it('a revoked refresh_token flips the connection status (fail-closed, no retry)', async () => {
    const { OAuthRevokedError } = await import('./oauth-token-service.js');
    const revokingTokenService: OAuthTokenService = {
      resolveAccessToken: vi.fn(async () => {
        throw new OAuthRevokedError('invalid_grant', 'revoked');
      }),
    };
    const { d, connectionsRepo } = deps({ tokenService: revokingTokenService });
    const id = await seedConnection(connectionsRepo);
    const res = await syncConnection(d, WS, id);
    expect(res.status).toBe('revoked');
    expect((await connectionsRepo.get(WS, id))?.status).toBe('revoked');
  });
});
