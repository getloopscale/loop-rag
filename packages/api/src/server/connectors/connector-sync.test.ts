/**
 * M12 connector-foundation (T4.2) — connector sync tests (hermetic).
 * Real vault + in-memory repos + fake token service + fake DriveClient.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type PgBoss from 'pg-boss';

import { describe, expect, it, vi } from 'vitest';

import { createInMemoryConnectionItems } from '../store/connection-items.js';
import { createInMemoryConnectionsRepository } from '../store/connections-store.js';
import { createInMemoryDocumentsRepository } from '../store/documents-store.js';

import { syncConnection, type ConnectorSyncDeps } from './connector-sync.js';
import { createCredentialVault } from './credential-vault.js';
import { createGoogleDriveConnector, type DriveClient, type DriveChange, type DriveFile } from './google-drive-connector.js';
import { createDropboxConnector, type DropboxClient } from './dropbox-connector.js';
import { createGmailConnector, type GmailClient } from './gmail-connector.js';
import { createGithubConnector, parseGithubConfig, type GithubClient } from './github-connector.js';
import { createSalesforceConnector, type SalesforceClient } from './salesforce-connector.js';
import { createBoxConnector, type BoxClient } from './box-connector.js';
import { createZendeskConnector, parseZendeskConfig, type ZendeskClient } from './zendesk-connector.js';
import { OAuthRevokedError } from './oauth-token-service.js';
import type { DeltaResult, DriveDescriptor, Microsoft365Client } from './microsoft365-client.js';
import { createMicrosoft365Connector } from './microsoft365-connector.js';
import { createNotionConnector } from './notion-connector.js';
import { createS3Connector } from './s3-connector.js';
import { createS3Client, parseS3Config, S3ApiError, S3ObjectNotFoundError, S3ObjectTooLargeError, type S3ListResult, type S3SourceClient } from './s3-client.js';
import { createSlackConnector } from './slack-connector.js';
import type { SlackClient, SlackMessage } from './slack-client.js';
import { createConfluenceConnector } from './confluence-connector.js';
import type { ConfluenceClient, ConfluencePage } from './confluence-client.js';
import { createJiraConnector } from './jira-connector.js';
import type { JiraClient, JiraIssueRef, JiraIssueContent } from './jira-client.js';
import { createWebCrawlerConnector, parseWebConfig } from './web-crawler-connector.js';
import type { PageFetcher as WebPageFetcher } from './web-page-fetcher.js';
import type { NotionBlockChildren, NotionClient, NotionSearchResult } from './notion-client.js';
import type { OAuthCredential, OAuthTokenService } from './oauth-token-service.js';
import { queueDatabase } from '../../../tests/support/queue-database.js';

const WS = 'ws_a';
const COL = 'col_1';
const SF_ORG = { instanceUrl: 'https://acme.my.salesforce.com', object: 'Case' };
const vault = createCredentialVault(randomBytes(32));

function fakeTokenService(): OAuthTokenService {
  return { resolveAccessToken: vi.fn(async (): Promise<{ accessToken: string }> => ({ accessToken: 'at-1' })) };
}

function fakeDrive(over: Partial<DriveClient> = {}): DriveClient {
  return {
    listFiles: vi.fn(async () => [] as DriveFile[]),
    accountEmail: vi.fn(async () => 'owner@example.com'),
    getStartPageToken: vi.fn(async () => 'cur-1'),
    listChanges: vi.fn(async () => ({ changes: [] as DriveChange[], newStartPageToken: 'cur-2' })),
    download: vi.fn(async (id: string) => Buffer.from(`content-of-${id}`)),
    export: vi.fn(async (id: string) => Buffer.from(`content-of-${id}`)),
    ...over,
  };
}

function fakeDropbox(over: Partial<DropboxClient> = {}): DropboxClient {
  return {
    listFiles: vi.fn(async () => []),
    getLatestCursor: vi.fn(async () => 'dbx-cur-1'),
    listChanges: vi.fn(async () => ({ changes: [], newCursor: 'dbx-cur-2' })),
    download: vi.fn(async (path: string) => Buffer.from(`content-of-${path}`)),
    ...over,
  };
}

async function seedDropboxConnection(
  connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>,
): Promise<string> {
  const cred: OAuthCredential = { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 };
  const enc = vault.encrypt(JSON.stringify(cred));
  const conn = await connectionsRepo.create(WS, {
    collection_id: COL,
    provider_id: 'dropbox',
    encrypted_credentials: enc.ciphertext,
    credentials_iv: enc.iv,
    credentials_tag: enc.tag,
  });
  return conn.id;
}

function fakeGmail(over: Partial<GmailClient> = {}): GmailClient {
  return {
    listMessageIds: vi.fn(async () => []),
    getLatestHistoryId: vi.fn(async () => 'H1'),
    listHistory: vi.fn(async () => ({ addedIds: [], deletedIds: [], newHistoryId: 'H2' })),
    getMessage: vi.fn(async (id: string) => ({ subject: `S-${id}`, from: 'a@b.c', date: 'd', body: `body-${id}`, bodyIsHtml: false })),
    ...over,
  };
}

async function seedGmailConnection(
  connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>,
): Promise<string> {
  const cred: OAuthCredential = { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 };
  const enc = vault.encrypt(JSON.stringify(cred));
  const conn = await connectionsRepo.create(WS, {
    collection_id: COL,
    provider_id: 'gmail',
    encrypted_credentials: enc.ciphertext,
    credentials_iv: enc.iv,
    credentials_tag: enc.tag,
  });
  return conn.id;
}

function fakeGithub(over: Partial<GithubClient> = {}): GithubClient {
  return {
    listPaths: vi.fn(async () => []),
    download: vi.fn(async (_repo: string, path: string) => Buffer.from(`content-of-${path}`)),
    ...over,
  };
}

async function seedGithubConnection(
  connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>,
): Promise<string> {
  // GitHub is api-key: the credential blob is a plaintext-ish config (still vault-encrypted).
  const enc = vault.encrypt(JSON.stringify({ token: 'ghp_x', repos: ['o/r'] }));
  const conn = await connectionsRepo.create(WS, {
    collection_id: COL,
    provider_id: 'github',
    encrypted_credentials: enc.ciphertext,
    credentials_iv: enc.iv,
    credentials_tag: enc.tag,
  });
  return conn.id;
}

function fakeSalesforce(over: Partial<SalesforceClient> = {}): SalesforceClient {
  return {
    queryIds: vi.fn(async () => ({ records: [], maxModstamp: '' })),
    getRecordText: vi.fn(async (id: string) => `Subject: rec-${id}`),
    ...over,
  };
}

async function seedSalesforceConnection(
  connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>,
): Promise<string> {
  const enc = vault.encrypt(JSON.stringify({ refreshToken: 'r', instanceUrl: 'https://x.my.salesforce.com', object: 'Case', fields: ['Subject'] }));
  const conn = await connectionsRepo.create(WS, {
    collection_id: COL,
    provider_id: 'salesforce',
    encrypted_credentials: enc.ciphertext,
    credentials_iv: enc.iv,
    credentials_tag: enc.tag,
  });
  return conn.id;
}

function fakeBox(over: Partial<BoxClient> = {}): BoxClient {
  return { listFiles: vi.fn(async () => []), download: vi.fn(async (id: string) => Buffer.from(`content-of-${id}`)), ...over };
}

async function seedBoxConnection(connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>): Promise<string> {
  const cred: OAuthCredential = { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 };
  const enc = vault.encrypt(JSON.stringify(cred));
  const conn = await connectionsRepo.create(WS, { collection_id: COL, provider_id: 'box', encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag });
  return conn.id;
}

function fakeZendesk(over: Partial<ZendeskClient> = {}): ZendeskClient {
  return { listArticles: vi.fn(async () => []), getArticle: vi.fn(async (id: string) => ({ title: `T-${id}`, bodyHtml: `<p>b-${id}</p>` })), ...over };
}

async function seedZendeskConnection(connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>): Promise<string> {
  const enc = vault.encrypt(JSON.stringify({ subdomain: 'acme', email: 'a@b.c', apiToken: 't' }));
  const conn = await connectionsRepo.create(WS, { collection_id: COL, provider_id: 'zendesk', encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag });
  return conn.id;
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

/** The ids of the connections are unique, so one is enough for every test. */
const items = createInMemoryConnectionItems();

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
    items,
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
      download: vi.fn(async () => Buffer.from('v1')),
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
      download: vi.fn(async () => Buffer.from('v2 CHANGED')),
    });
    const res = await syncConnection({ ...d, connectorFactory: () => createGoogleDriveConnector(drive2) }, WS, id);
    expect(res.bumped).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, 'f1'))?.version).toBe(2);
  });

  it('a removed Drive source deletes the looprag document', async () => {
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

  it('removes what a run from before brought and is not wanted, as a file in the trash', async () => {
    const old = [{ id: 'f1', name: 'a', mimeType: 'text/plain' }, { id: 'f2', name: 'b', mimeType: 'text/plain' }];
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createGoogleDriveConnector(fakeDrive({ listFiles: async () => old })) });
    const id = await seedConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    const video = { externalId: 'v', name: 'v.mp4', mimeType: 'video/mp4' };
    await d.items.save(id, video, null, new Date(0));
    await connectionsRepo.finishSync(WS, id, (await connectionsRepo.claimForSync(WS, id))!, { status: 'active', failure: null, cursor: 'from-before', item_count: 3, failed_item_count: 0, unknown_reader_count: 0 });

    const drive = fakeDrive({ listFiles: async () => [old[0]!, { ...old[1]!, trashed: true }] });
    const res = await syncConnection({ ...d, connectorFactory: () => createGoogleDriveConnector(drive) }, WS, id);
    expect(res).toMatchObject({ deleted: 1, failed: 0 });
    expect(await documentsRepo.checkExternalId(WS, COL, 'f1')).toBeDefined();
    expect(await documentsRepo.checkExternalId(WS, COL, 'f2')).toBeUndefined();
    expect((await d.items.count(id)).item_count).toBe(1);
  });

  it('advances the cursor only on a successful run', async () => {
    const drive = fakeDrive({ getStartPageToken: vi.fn(async () => 'cursor-42') });
    const { d, connectionsRepo } = deps({ connectorFactory: () => createGoogleDriveConnector(drive) });
    const id = await seedConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    expect((await connectionsRepo.get(WS, id))?.cursor).toContain('cursor-42');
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
      download: vi.fn(async (id: string) => {
        order.push(`fetch:${id}`);
        return Buffer.from(`c-${id}`);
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
    const queue = { ...queueDatabase, send: vi.fn(async () => 'job-1') } as unknown as PgBoss;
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
      items, connectionsRepo,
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
      items, connectionsRepo, documentsRepo, vault, tokenService: () => fakeTokenService(),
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

  // T5.1 — Microsoft 365 sync lifecycle, one behavior per test (shared setup helper).
  const MS_TXT = 'text/plain';
  const MS_EXTERNAL_ID = 'd1:i1';
  /** A fake Microsoft365Client with scripted delta + downloadContent. */
  function msClient(delta: Microsoft365Client['delta'], body: string): Microsoft365Client {
    return {
      listDrives: vi.fn(async (): Promise<DriveDescriptor[]> => [{ id: 'd1', name: 'OneDrive' }]),
      delta,
      downloadContent: vi.fn(async () => Buffer.from(body)),
    };
  }
  const oneItemDelta = (link: string): Microsoft365Client['delta'] =>
    vi.fn(async (): Promise<DeltaResult> => ({ items: [{ id: 'i1', name: 'a.txt', file: { mimeType: MS_TXT } }], deltaLink: link }));

  /** Seed a microsoft-365 connection + repos; return the deps-builder and handles. */
  async function seedMs(): Promise<{
    conn: { id: string };
    connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>;
    documentsRepo: ReturnType<typeof createInMemoryDocumentsRepository>;
    depsFor: (client: Microsoft365Client) => ConnectorSyncDeps;
  }> {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    const cred: OAuthCredential = { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3_600_000 };
    const enc = vault.encrypt(JSON.stringify(cred));
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 'microsoft-365',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });
    const depsFor = (client: Microsoft365Client): ConnectorSyncDeps => ({
      items, connectionsRepo, documentsRepo, vault, tokenService: () => fakeTokenService(),
      connectorFactory: (providerId) =>
        providerId === 'microsoft-365'
          ? createMicrosoft365Connector(client, { sleep: async (): Promise<void> => undefined })
          : createGoogleDriveConnector(fakeDrive()),
    });
    return { conn, connectionsRepo, documentsRepo, depsFor };
  }

  // M15 (T1.2) — the auth seam: a non-OAuth provider (tokenService → undefined) skips
  // the OAuth token resolution and the connector receives the RAW decrypted credential.
  it('test_non_oauth_provider_skips_token_resolution_and_passes_raw_credential', async () => {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    // A non-OAuth credential shape (S3 static creds) — NOT an OAuthCredential.
    const rawCred = JSON.stringify({ accessKeyId: 'AKIA', secretAccessKey: 'skritt', region: 'us-east-1', bucket: 'b' });
    const enc = vault.encrypt(rawCred);
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 's3',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });
    // A tokenService factory SPY that records the provider it was asked about and
    // returns undefined for the non-OAuth provider (the seam under test). If the seam
    // regressed and tried to resolve a token, `resolveAccessToken` on this would fire.
    const resolveSpy = vi.fn(async (): Promise<{ accessToken: string }> => ({ accessToken: 'SHOULD-NOT-BE-USED' }));
    const oauthStub: OAuthTokenService = { resolveAccessToken: resolveSpy };
    const tokenServiceSpy = vi.fn((providerId: string) => (providerId === 's3' ? undefined : oauthStub));
    let receivedCredential: string | undefined;
    const d: ConnectorSyncDeps = {
      items, connectionsRepo, documentsRepo, vault,
      tokenService: tokenServiceSpy,
      connectorFactory: (_providerId, credentialMaterial) => {
        receivedCredential = credentialMaterial;
        // a trivial connector that discovers nothing (we only assert the credential wiring)
        return {
          providerId: 's3',
          discover: () => Promise.resolve({ sources: (async function* () { /* none */ })(), nextCursor: '' }),
          fetch: () => Promise.resolve({ text: '', mimeType: '' }),
        };
      },
    };
    await syncConnection(d, WS, conn.id);
    // the token service factory WAS consulted for 's3' (and returned undefined)...
    expect(tokenServiceSpy).toHaveBeenCalledWith('s3');
    // ...the connector got the RAW decrypted credential, not a resolved access token...
    expect(receivedCredential).toBe(rawCred);
    // ...and no token was ever resolved (the OAuth step was genuinely skipped).
    expect(resolveSpy).not.toHaveBeenCalled();
  });

  // M16 (T1.2) — the credential-less seam: a connection with EMPTY iv/tag stores a
  // PLAINTEXT config; the sync skips BOTH the vault decrypt AND the token service.
  it('test_credential_less_provider_skips_decrypt_and_token_service', async () => {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    // A web crawl config stored PLAINTEXT (empty iv/tag) — NOT encrypted.
    const plaintextConfig = JSON.stringify({ seedUrl: 'https://example.com', maxDepth: 2, maxPages: 50 });
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 'web',
      encrypted_credentials: plaintextConfig, credentials_iv: '', credentials_tag: '',
    });
    // A vault whose decrypt would THROW if called (proves the sync never decrypts).
    const decryptSpy = vi.fn(() => { throw new Error('decrypt MUST NOT be called for a credential-less connection'); });
    const spyVault = { ...vault, decrypt: decryptSpy } as unknown as typeof vault;
    const tokenServiceSpy = vi.fn(() => undefined);
    let receivedCredential: string | undefined;
    const d: ConnectorSyncDeps = {
      items, connectionsRepo, documentsRepo, vault: spyVault,
      tokenService: tokenServiceSpy,
      connectorFactory: (_providerId, credentialMaterial) => {
        receivedCredential = credentialMaterial;
        return {
          providerId: 'web',
          discover: () => Promise.resolve({ sources: (async function* () { /* none */ })(), nextCursor: '' }),
          fetch: () => Promise.resolve({ text: '', mimeType: '' }),
        };
      },
    };
    await syncConnection(d, WS, conn.id);
    // the connector got the RAW plaintext config...
    expect(receivedCredential).toBe(plaintextConfig);
    // ...the vault decrypt was NEVER called (no credential to decrypt)...
    expect(decryptSpy).not.toHaveBeenCalled();
    // ...and the token service was NEVER consulted (no OAuth for a credential-less provider).
    expect(tokenServiceSpy).not.toHaveBeenCalled();
  });

  it('test_oauth_provider_still_resolves_token_unchanged', async () => {
    // Regression: an OAuth provider (tokenService returns a real service) still resolves
    // + passes the ACCESS TOKEN (not the raw credential) — the seam did not regress OAuth.
    const svc: OAuthTokenService = { resolveAccessToken: vi.fn(async () => ({ accessToken: 'resolved-at' })) };
    let received: string | undefined;
    const { d, connectionsRepo } = deps(
      {
        tokenService: () => svc,
        connectorFactory: (_p, cred) => {
          received = cred;
          return createGoogleDriveConnector(fakeDrive());
        },
      },
      svc,
    );
    const id = await seedConnection(connectionsRepo); // google-drive connection
    await syncConnection(d, WS, id);
    expect(svc.resolveAccessToken).toHaveBeenCalled();
    expect(received).toBe('resolved-at'); // the resolved access token, NOT the raw OAuthCredential JSON
  });

  it('T5.1 — a first Microsoft 365 sync ingests a driveItem by external_id "{driveId}:{itemId}" and advances the JSON cursor', async () => {
    const { conn, connectionsRepo, documentsRepo, depsFor } = await seedMs();
    const res = await syncConnection(depsFor(msClient(oneItemDelta('link-d1-v1'), 'v1 body')), WS, conn.id);
    expect(res.ingested).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, MS_EXTERNAL_ID))?.version).toBe(1);
    expect(JSON.parse((await connectionsRepo.get(WS, conn.id))?.cursor ?? '{}')).toEqual({ d1: 'link-d1-v1' });
  });

  it('T5.1 — an unchanged re-sync is a no-op (M11 content-addressed dedup)', async () => {
    const { conn, documentsRepo, depsFor } = await seedMs();
    await syncConnection(depsFor(msClient(oneItemDelta('l1'), 'same body')), WS, conn.id);
    const res = await syncConnection(depsFor(msClient(oneItemDelta('l2'), 'same body')), WS, conn.id);
    expect(res.bumped).toBe(0);
    expect((await documentsRepo.checkExternalId(WS, COL, MS_EXTERNAL_ID))?.version).toBe(1);
  });

  it('T5.1 — a changed driveItem version-bumps the document', async () => {
    const { conn, documentsRepo, depsFor } = await seedMs();
    await syncConnection(depsFor(msClient(oneItemDelta('l1'), 'v1 body')), WS, conn.id);
    const res = await syncConnection(depsFor(msClient(oneItemDelta('l2'), 'v2 CHANGED body')), WS, conn.id);
    expect(res.bumped).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, MS_EXTERNAL_ID))?.version).toBe(2);
  });

  it('T5.1 — a deleted tombstone deletes the looprag document', async () => {
    const { conn, documentsRepo, depsFor } = await seedMs();
    await syncConnection(depsFor(msClient(oneItemDelta('l1'), 'v1 body')), WS, conn.id);
    const deletedDelta = vi.fn(async (): Promise<DeltaResult> => ({
      items: [{ id: 'i1', name: '', deleted: { state: 'deleted' } }], deltaLink: 'l2',
    }));
    const res = await syncConnection(depsFor(msClient(deletedDelta, '')), WS, conn.id);
    expect(res.deleted).toBe(1);
    expect(await documentsRepo.checkExternalId(WS, COL, MS_EXTERNAL_ID)).toBeUndefined();
  });

  // M15 (T5.1) — the S3 (non-OAuth) sync path end-to-end: tokenService('s3')===undefined,
  // a fake S3SourceClient → the real S3Connector via connectorFactory('s3', rawCred).
  const S3_KEY = 'docs/report.txt';
  function fakeS3(list: S3SourceClient['list'], body: string, over: Partial<S3SourceClient> = {}): S3SourceClient {
    return { list, fetch: vi.fn(async () => Buffer.from(body)), ...over };
  }
  const oneObjectList = (): S3SourceClient['list'] =>
    vi.fn(async (): Promise<S3ListResult> => ({ objects: [{ key: S3_KEY, size: 8 }] }));

  async function seedS3(): Promise<{
    conn: { id: string };
    documentsRepo: ReturnType<typeof createInMemoryDocumentsRepository>;
    tokenSpy: ReturnType<typeof vi.fn>;
    depsFor: (client: S3SourceClient) => ConnectorSyncDeps;
  }> {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    // A NON-OAuth (S3 static) credential blob.
    const rawCred = JSON.stringify({ accessKeyId: 'AKIA', secretAccessKey: 's', region: 'us-east-1', bucket: 'b' });
    const enc = vault.encrypt(rawCred);
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 's3',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });
    // The token service factory must NEVER be invoked for a non-OAuth provider.
    const tokenSpy = vi.fn(() => undefined);
    const depsFor = (client: S3SourceClient): ConnectorSyncDeps => ({
      items, connectionsRepo, documentsRepo, vault, tokenService: tokenSpy,
      connectorFactory: (providerId) =>
        providerId === 's3' ? createS3Connector(client) : createGoogleDriveConnector(fakeDrive()),
    });
    return { conn, documentsRepo, tokenSpy, depsFor };
  }

  it('T5.1 — a first S3 sync ingests an object by external_id=Key; the OAuth token step is SKIPPED', async () => {
    const { conn, documentsRepo, tokenSpy, depsFor } = await seedS3();
    const res = await syncConnection(depsFor(fakeS3(oneObjectList(), 'v1 body')), WS, conn.id);
    expect(res.ingested).toBe(1);
    const doc = await documentsRepo.checkExternalId(WS, COL, S3_KEY);
    expect(doc?.version).toBe(1);
    // the non-OAuth seam: tokenService was consulted (returned undefined) but never resolved a token
    expect(tokenSpy).toHaveBeenCalledWith('s3');
  });

  it('T5.1 — an unchanged S3 re-sync is a no-op (content-addressed dedup)', async () => {
    const { conn, documentsRepo, depsFor } = await seedS3();
    await syncConnection(depsFor(fakeS3(oneObjectList(), 'same body')), WS, conn.id);
    const unchanged = await syncConnection(depsFor(fakeS3(oneObjectList(), 'same body')), WS, conn.id);
    expect(unchanged.bumped).toBe(0);
    expect((await documentsRepo.checkExternalId(WS, COL, S3_KEY))?.version).toBe(1);
  });

  it('T5.1 — a changed S3 object version-bumps', async () => {
    const { conn, documentsRepo, depsFor } = await seedS3();
    await syncConnection(depsFor(fakeS3(oneObjectList(), 'v1 body')), WS, conn.id);
    const changed = await syncConnection(depsFor(fakeS3(oneObjectList(), 'CHANGED body')), WS, conn.id);
    expect(changed.bumped).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, S3_KEY))?.version).toBe(2);
  });

  // #104 — a connector sync of a PDF that OCR cannot read threads ocr_gap into the created
  // document's metadata (end-to-end: real S3 connector → helper → detection → resolveIngest).
  it('#104 — an S3 sync of a PDF without readable words sets metadata.ocr_gap on the created document', async () => {
    const scanned = readFileSync(fileURLToPath(new URL('../../../tests/fixtures/picture-without-words.pdf', import.meta.url)));
    const PDF_KEY = 'docs/scan.pdf';
    const pdfList = vi.fn(async (): Promise<S3ListResult> => ({ objects: [{ key: PDF_KEY, size: scanned.length }] }));
    const { conn, documentsRepo, depsFor } = await seedS3();
    const res = await syncConnection(depsFor(fakeS3(pdfList, '', { fetch: vi.fn(async () => scanned) })), WS, conn.id);
    expect(res.ingested).toBe(1);
    const doc = await documentsRepo.checkExternalId(WS, COL, PDF_KEY);
    expect(doc?.metadata['ocr_gap']).toBe(true);
  }, 30_000);

  it('#104 — an S3 sync of a text object does NOT set metadata.ocr_gap', async () => {
    const { conn, documentsRepo, depsFor } = await seedS3();
    await syncConnection(depsFor(fakeS3(oneObjectList(), 'plain text body content')), WS, conn.id);
    const doc = await documentsRepo.checkExternalId(WS, COL, S3_KEY);
    expect(doc?.metadata['ocr_gap']).toBeUndefined();
  });

  it('T5.1 — an object deleted mid-sync (NoSuchKey on fetch) is skipped; the sweep completes', async () => {
    const { conn, documentsRepo, depsFor } = await seedS3();
    // list returns two objects; the first vanishes at fetch time (NoSuchKey).
    const list = vi.fn(async (): Promise<S3ListResult> => ({
      objects: [{ key: 'gone.txt', size: 1 }, { key: 'ok.txt', size: 2 }],
    }));
    let call = 0;
    const fetch = vi.fn(async () => {
      call += 1;
      if (call === 1) throw new S3ObjectNotFoundError('gone.txt');
      return Buffer.from('ok body');
    });
    const res = await syncConnection(depsFor(fakeS3(list, '', { fetch })), WS, conn.id);
    // the vanished object is skipped; the other is ingested; the run does NOT fail
    expect(res.ingested).toBe(1);
    expect(res.failed).toBe(1);
    expect(res.status).toBe('active');
    expect(await documentsRepo.checkExternalId(WS, COL, 'gone.txt')).toBeUndefined();
    expect(await documentsRepo.checkExternalId(WS, COL, 'ok.txt')).toBeDefined();
  });

  it('T5.1 (PIPE-01) — an OVERSIZED object is skipped (poison-pill guard); the sweep completes active', async () => {
    const { conn, documentsRepo, depsFor } = await seedS3();
    const list = vi.fn(async (): Promise<S3ListResult> => ({
      objects: [{ key: 'huge.txt', size: 9_999_999 }, { key: 'ok.txt', size: 2 }],
    }));
    let call = 0;
    const fetch = vi.fn(async () => {
      call += 1;
      if (call === 1) throw new S3ObjectTooLargeError('huge.txt', 9_999_999, 100);
      return Buffer.from('ok body');
    });
    const res = await syncConnection(depsFor(fakeS3(list, '', { fetch })), WS, conn.id);
    expect(res.ingested).toBe(1);
    expect(res.failed).toBe(1);
    expect(res.status).toBe('active'); // one bad object did NOT wedge the whole sweep
    expect(await documentsRepo.checkExternalId(WS, COL, 'ok.txt')).toBeDefined();
  });

  it('T5.1 (PIPE-02) — a corrupt stored S3 credential flips the connection to error, never stuck in syncing', async () => {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    // A malformed credential blob (not valid JSON) → parseS3Config throws at factory time.
    const enc = vault.encrypt('this-is-not-json');
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 's3',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });
    const d: ConnectorSyncDeps = {
      items, connectionsRepo, documentsRepo, vault,
      tokenService: () => undefined,
      // the REAL factory: parseS3Config throws on the corrupt blob.
      connectorFactory: (providerId, cred) =>
        providerId === 's3' ? createS3Connector(createS3Client(parseS3Config(cred))) : createGoogleDriveConnector(fakeDrive()),
    };
    await expect(syncConnection(d, WS, conn.id)).rejects.toBeInstanceOf(S3ApiError);
    // the connection is 'error' (recoverable via retry) — NOT stuck in 'syncing' forever.
    expect((await connectionsRepo.get(WS, conn.id))?.status).toBe('error');
  });

  // M16 (T5.1) — the WEB (no-credential) sync path end-to-end: empty iv/tag → plaintext
  // config → no vault/token → the real WebCrawlerConnector via connectorFactory('web').
  it('T5.1 — a web sync crawls a fake site and ingests pages by external_id=url; vault+token skipped', async () => {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    // A web crawl config stored PLAINTEXT (empty iv/tag).
    const config = JSON.stringify({ seedUrl: 'https://site.test/', maxDepth: 2, maxPages: 50 });
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 'web',
      encrypted_credentials: config, credentials_iv: '', credentials_tag: '',
    });
    // A fake 2-page site (seed links to /a). The vault decrypt would THROW if called.
    const pages: Record<string, string> = {
      'https://site.test/': '<html><body><a href="/a">A</a></body></html>',
      'https://site.test/a': '<html><body>page a content</body></html>',
    };
    const fetcher: WebPageFetcher = {
      fetchPage: vi.fn(async (url: string) => {
        const body = pages[url.replace(/\/$/, '') === 'https://site.test' ? 'https://site.test/' : url];
        return body === undefined ? null : { status: 200, contentType: 'text/html', body };
      }),
    };
    const decryptSpy = vi.fn(() => { throw new Error('decrypt MUST NOT be called for web'); });
    const tokenSpy = vi.fn(() => undefined);
    const d: ConnectorSyncDeps = {
      items, connectionsRepo, documentsRepo,
      vault: { ...vault, decrypt: decryptSpy },
      tokenService: tokenSpy,
      connectorFactory: (providerId, cred) =>
        providerId === 'web'
          ? createWebCrawlerConnector(parseWebConfig(cred), { fetcher, robotsFor: async () => ({ isAllowed: () => true }) })
          : createGoogleDriveConnector(fakeDrive()),
    };
    const res = await syncConnection(d, WS, conn.id);
    expect(res.ingested).toBe(2); // seed + /a
    expect(await documentsRepo.checkExternalId(WS, COL, 'https://site.test/')).toBeDefined();
    expect(await documentsRepo.checkExternalId(WS, COL, 'https://site.test/a')).toBeDefined();
    // the no-credential seam: no vault decrypt, no token service consulted.
    expect(decryptSpy).not.toHaveBeenCalled();
    expect(tokenSpy).not.toHaveBeenCalled();
  });

  it('T5.1 — an unchanged web re-crawl is a no-op (content-addressed dedup)', async () => {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    const config = JSON.stringify({ seedUrl: 'https://site.test/', maxDepth: 1, maxPages: 10 });
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 'web',
      encrypted_credentials: config, credentials_iv: '', credentials_tag: '',
    });
    const fetcher: WebPageFetcher = {
      fetchPage: vi.fn(async () => ({ status: 200, contentType: 'text/html', body: '<html><body>same content</body></html>' })),
    };
    const d: ConnectorSyncDeps = {
      items, connectionsRepo, documentsRepo, tokenService: () => undefined,
      connectorFactory: (providerId, cred) =>
        providerId === 'web'
          ? createWebCrawlerConnector(parseWebConfig(cred), { fetcher, robotsFor: async () => ({ isAllowed: () => true }) })
          : createGoogleDriveConnector(fakeDrive()),
    };
    await syncConnection(d, WS, conn.id);
    const v1 = (await documentsRepo.checkExternalId(WS, COL, 'https://site.test/'))?.version;
    const res = await syncConnection(d, WS, conn.id);
    expect(res.bumped).toBe(0); // unchanged content → no version bump
    expect((await documentsRepo.checkExternalId(WS, COL, 'https://site.test/'))?.version).toBe(v1);
  });

  // M17 (T5.1) — the SLACK (oauth2 no-refresh) sync path end-to-end: the token service is
  // consulted but NEVER refreshes (far-future expiry, M13 pattern), a thread is ingested by
  // external_id={channel}:{thread_ts} via the real SlackConnector.
  it('T5.1 — a slack sync ingests a thread by external_id; the token is resolved but NEVER refreshed', async () => {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    // A Slack bot token stored with a far-future expiry (no refresh — M13 pattern).
    const cred: OAuthCredential = { accessToken: 'xoxb-bot', refreshToken: '', expiresAt: Number.MAX_SAFE_INTEGER };
    const enc = vault.encrypt(JSON.stringify(cred));
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 'slack',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });
    const slackClient: SlackClient = {
      listChannels: vi.fn(async () => ({ channels: [{ id: 'C1', name: 'general', isMember: true }], nextCursor: '' })),
      getHistory: vi.fn(async () => ({ messages: [{ ts: 'T1', threadTs: 'T1', text: 'decision <@U1>', replyCount: 1 }] as SlackMessage[], nextCursor: '' })),
      getReplies: vi.fn(async () => ({ messages: [{ ts: 'T1', threadTs: 'T1', text: 'decision <@U1>' }, { ts: 'R1', threadTs: 'T1', text: 'agreed' }] as SlackMessage[], nextCursor: '' })),
      workspaceUrl: vi.fn(async () => undefined),
      userName: vi.fn(async () => undefined),
    };
    // A NO-REFRESH token service (far-future expiry → returns the token, never refreshes).
    const resolveSpy = vi.fn(async (c: OAuthCredential): Promise<{ accessToken: string }> => ({ accessToken: c.accessToken }));
    const tokenSvc: OAuthTokenService = { resolveAccessToken: resolveSpy };
    const d: ConnectorSyncDeps = {
      items, connectionsRepo, documentsRepo, vault, tokenService: () => tokenSvc,
      connectorFactory: (providerId) =>
        providerId === 'slack' ? createSlackConnector(slackClient) : createGoogleDriveConnector(fakeDrive()),
    };
    const res = await syncConnection(d, WS, conn.id);
    expect(res.ingested).toBe(1);
    expect(await documentsRepo.checkExternalId(WS, COL, 'C1:T1')).toBeDefined();
    // XVAL-F1 — an unchanged re-sync is a no-op (sha256 content-dedup), parity with s3/web T5.1.
    const v1 = (await documentsRepo.checkExternalId(WS, COL, 'C1:T1'))?.version;
    const res2 = await syncConnection(d, WS, conn.id);
    expect(res2.bumped).toBe(0);
    expect((await documentsRepo.checkExternalId(WS, COL, 'C1:T1'))?.version).toBe(v1);
    // the token WAS resolved on EACH sync (2×) with the far-future-expiry credential — the M13
    // no-refresh contract means resolveAccessToken sees MAX_SAFE_INTEGER and never rotates it.
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(resolveSpy).toHaveBeenCalledWith(expect.objectContaining({ expiresAt: Number.MAX_SAFE_INTEGER }));
    // no refresh → the stored credential was never re-encrypted (ciphertext unchanged across both syncs).
    expect((await connectionsRepo.get(WS, conn.id))?.encrypted_credentials).toBe(enc.ciphertext);
  });

  // M18 (T6.1) — the ATLASSIAN refresh axis end-to-end: a rotated refresh_token is PERSISTED
  // (the stored ciphertext CHANGES — the opposite of the M17 no-refresh assertion).
  it('T6.1 — a confluence sync ingests a page by external_id and PERSISTS the rotated refresh_token', async () => {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    // Refresh-axis credential: empty access token + expiry 0 → the first sync refreshes.
    const cred: OAuthCredential = { accessToken: '', refreshToken: 'atl-rt-1', expiresAt: 0 };
    const enc = vault.encrypt(JSON.stringify(cred));
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 'confluence',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });
    const confluenceClient: ConfluenceClient = {
      searchPages: vi.fn(async () => ({ pages: [{ id: 'PG1', title: 'Runbook', lastModified: '2026-01-01T00:00:00Z' }] as ConfluencePage[], nextCursor: '' })),
      getPageBody: vi.fn(async () => '<p>on-call steps</p>'),
    };
    // A ROTATING token service: resolveAccessToken returns a NEW refresh_token in `updated`
    // (the Atlassian axis) → the sync re-encrypts + persists it.
    const resolveSpy = vi.fn(async (): Promise<{ accessToken: string; updated: OAuthCredential }> => ({
      accessToken: 'fresh-at',
      updated: { accessToken: 'fresh-at', refreshToken: 'atl-rt-ROTATED', expiresAt: Date.now() + 3_600_000 },
    }));
    const tokenSvc: OAuthTokenService = { resolveAccessToken: resolveSpy };
    const d: ConnectorSyncDeps = {
      items, connectionsRepo, documentsRepo, vault, tokenService: () => tokenSvc,
      connectorFactory: (providerId) =>
        providerId === 'confluence' ? createConfluenceConnector(confluenceClient) : createGoogleDriveConnector(fakeDrive()),
    };
    const res = await syncConnection(d, WS, conn.id);
    expect(res.ingested).toBe(1);
    expect(await documentsRepo.checkExternalId(WS, COL, 'PG1')).toBeDefined();
    // the rotated refresh_token was PERSISTED — the stored ciphertext CHANGED (re-encrypt).
    expect((await connectionsRepo.get(WS, conn.id))?.encrypted_credentials).not.toBe(enc.ciphertext);
    // an unchanged re-sync is a no-op (sha256 dedup).
    const v1 = (await documentsRepo.checkExternalId(WS, COL, 'PG1'))?.version;
    const res2 = await syncConnection(d, WS, conn.id);
    expect(res2.bumped).toBe(0);
    expect((await documentsRepo.checkExternalId(WS, COL, 'PG1'))?.version).toBe(v1);
  });

  it('T6.1 — a jira sync ingests an issue by external_id (id) with summary+ADF assembled', async () => {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    const cred: OAuthCredential = { accessToken: '', refreshToken: 'atl-rt', expiresAt: 0 };
    const enc = vault.encrypt(JSON.stringify(cred));
    const conn = await connectionsRepo.create(WS, {
      collection_id: COL, provider_id: 'jira',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });
    const jiraClient: JiraClient = {
      searchIssues: vi.fn(async () => ({ issues: [{ id: '10001', key: 'OPS-7', updated: '2026-02-02T00:00:00Z' }] as JiraIssueRef[], nextPageToken: '' })),
      getIssue: vi.fn(async (): Promise<JiraIssueContent> => ({
        summary: 'Deploy failed',
        description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'pipeline red' }] }] },
        comments: [{ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'rolled back' }] }] }],
      })),
    };
    const tokenSvc: OAuthTokenService = { resolveAccessToken: vi.fn(async (): Promise<{ accessToken: string }> => ({ accessToken: 'fresh-at' })) };
    const d: ConnectorSyncDeps = {
      items, connectionsRepo, documentsRepo, vault, tokenService: () => tokenSvc,
      connectorFactory: (providerId) =>
        providerId === 'jira' ? createJiraConnector(jiraClient) : createGoogleDriveConnector(fakeDrive()),
    };
    const res = await syncConnection(d, WS, conn.id);
    expect(res.ingested).toBe(1);
    // external_id is the immutable issue id (not the key), stable across key renames.
    expect(await documentsRepo.checkExternalId(WS, COL, '10001')).toBeDefined();
    expect(await documentsRepo.checkExternalId(WS, COL, 'OPS-7')).toBeUndefined();
    // an unchanged re-sync is a no-op (sha256 dedup over the ADF-assembled text) — parity with confluence.
    const v1 = (await documentsRepo.checkExternalId(WS, COL, '10001'))?.version;
    const res2 = await syncConnection(d, WS, conn.id);
    expect(res2.bumped).toBe(0);
    expect((await documentsRepo.checkExternalId(WS, COL, '10001'))?.version).toBe(v1);
  });
});

describe('connector-sync — Dropbox (v4 M0 T2.3)', () => {
  it('test_dropbox_sync_ingests_each_file_with_external_id', async () => {
    const dbx = fakeDropbox({
      listFiles: vi.fn(async () => [
        { path: '/a.txt', name: 'a.txt' },
        { path: '/b.md', name: 'b.md' },
      ]),
    });
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createDropboxConnector(dbx) });
    const id = await seedDropboxConnection(connectionsRepo);
    const res = await syncConnection(d, WS, id);
    expect(res.ingested).toBe(2);
    expect(await documentsRepo.checkExternalId(WS, COL, '/a.txt')).toBeDefined();
    expect(await documentsRepo.checkExternalId(WS, COL, '/b.md')).toBeDefined();
    expect((await connectionsRepo.get(WS, id))?.cursor).toBe('dbx-cur-1'); // baseline cursor persisted
  });

  it('test_dropbox_resync_unchanged_is_noop_changed_bumps_version', async () => {
    const dbx1 = fakeDropbox({
      listFiles: vi.fn(async () => [{ path: '/a.txt', name: 'a.txt' }]),
      download: vi.fn(async () => Buffer.from('v1')),
    });
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createDropboxConnector(dbx1) });
    const id = await seedDropboxConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    expect((await documentsRepo.checkExternalId(WS, COL, '/a.txt'))?.version).toBe(1);

    const dbx2 = fakeDropbox({
      listChanges: vi.fn(async () => ({
        changes: [{ path: '/a.txt', removed: false, file: { path: '/a.txt', name: 'a.txt' } }],
        newCursor: 'dbx-cur-3',
      })),
      download: vi.fn(async () => Buffer.from('v2 CHANGED')),
    });
    const res = await syncConnection({ ...d, connectorFactory: () => createDropboxConnector(dbx2) }, WS, id);
    expect(res.bumped).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, '/a.txt'))?.version).toBe(2);
  });

  it('test_dropbox_removed_source_deletes_document', async () => {
    const dbx1 = fakeDropbox({ listFiles: vi.fn(async () => [{ path: '/a.txt', name: 'a.txt' }]) });
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createDropboxConnector(dbx1) });
    const id = await seedDropboxConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    const doc = await documentsRepo.checkExternalId(WS, COL, '/a.txt');
    expect(doc).toBeDefined();

    const dbx2 = fakeDropbox({
      listChanges: vi.fn(async () => ({ changes: [{ path: '/a.txt', removed: true }], newCursor: 'dbx-cur-9' })),
    });
    const res = await syncConnection({ ...d, connectorFactory: () => createDropboxConnector(dbx2) }, WS, id);
    expect(res.deleted).toBe(1);
    expect(await documentsRepo.get(WS, doc!.id)).toBeUndefined();
  });

  it('test_dropbox_revoked_token_flips_status_and_skips', async () => {
    const revokedSvc: OAuthTokenService = {
      resolveAccessToken: vi.fn(async () => {
        throw new OAuthRevokedError('refresh token revoked', 'revoked');
      }),
    };
    const { d, connectionsRepo } = deps({ connectorFactory: () => createDropboxConnector(fakeDropbox()) }, revokedSvc);
    const id = await seedDropboxConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    expect((await connectionsRepo.get(WS, id))?.status).toBe('revoked'); // fail-closed
  });
});

describe('connector-sync — Gmail (v4 M1 T2.3)', () => {
  it('test_gmail_sync_ingests_each_message_with_external_id', async () => {
    const gm = fakeGmail({ listMessageIds: vi.fn(async () => ['m1', 'm2']), getLatestHistoryId: vi.fn(async () => 'H10') });
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createGmailConnector(gm) });
    const id = await seedGmailConnection(connectionsRepo);
    const res = await syncConnection(d, WS, id);
    expect(res.ingested).toBe(2);
    expect(await documentsRepo.checkExternalId(WS, COL, 'm1')).toBeDefined();
    expect(await documentsRepo.checkExternalId(WS, COL, 'm2')).toBeDefined();
    expect((await connectionsRepo.get(WS, id))?.cursor).toBe('H10'); // historyId baseline persisted
  });

  it('test_gmail_resync_unchanged_is_noop_changed_bumps_version', async () => {
    const gm1 = fakeGmail({
      listMessageIds: vi.fn(async () => ['m1']),
      getMessage: vi.fn(async () => ({ subject: 'S', from: 'a', date: 'd', body: 'v1', bodyIsHtml: false })),
    });
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createGmailConnector(gm1) });
    const id = await seedGmailConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    expect((await documentsRepo.checkExternalId(WS, COL, 'm1'))?.version).toBe(1);

    const gm2 = fakeGmail({
      listHistory: vi.fn(async () => ({ addedIds: ['m1'], deletedIds: [], newHistoryId: 'H3' })),
      getMessage: vi.fn(async () => ({ subject: 'S', from: 'a', date: 'd', body: 'v2 CHANGED', bodyIsHtml: false })),
    });
    const res = await syncConnection({ ...d, connectorFactory: () => createGmailConnector(gm2) }, WS, id);
    expect(res.bumped).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, 'm1'))?.version).toBe(2);
  });

  it('test_gmail_deleted_message_deletes_document', async () => {
    const gm1 = fakeGmail({ listMessageIds: vi.fn(async () => ['m1']) });
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createGmailConnector(gm1) });
    const id = await seedGmailConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    const doc = await documentsRepo.checkExternalId(WS, COL, 'm1');
    expect(doc).toBeDefined();

    const gm2 = fakeGmail({ listHistory: vi.fn(async () => ({ addedIds: [], deletedIds: ['m1'], newHistoryId: 'H9' })) });
    const res = await syncConnection({ ...d, connectorFactory: () => createGmailConnector(gm2) }, WS, id);
    expect(res.deleted).toBe(1);
    expect(await documentsRepo.get(WS, doc!.id)).toBeUndefined();
  });

  it('test_gmail_revoked_token_flips_status_and_skips', async () => {
    const revokedSvc: OAuthTokenService = {
      resolveAccessToken: vi.fn(async () => {
        throw new OAuthRevokedError('google refresh revoked', 'revoked');
      }),
    };
    const { d, connectionsRepo } = deps({ connectorFactory: () => createGmailConnector(fakeGmail()) }, revokedSvc);
    const id = await seedGmailConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    expect((await connectionsRepo.get(WS, id))?.status).toBe('revoked');
  });
});

describe('connector-sync — GitHub (v4 M2 T2.3)', () => {
  // GitHub is api-key: tokenService returns undefined for 'github'; the connector is built
  // from the RAW decrypted config JSON (real parseGithubConfig + injected fake client).
  function githubDeps(gh: GithubClient): { d: ConnectorSyncDeps; connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>; documentsRepo: ReturnType<typeof createInMemoryDocumentsRepository> } {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    const d: ConnectorSyncDeps = {
      items, connectionsRepo,
      documentsRepo,
      vault,
      tokenService: (pid) => (pid === 'github' ? undefined : fakeTokenService()),
      connectorFactory: (_pid, cred) => createGithubConnector(gh, parseGithubConfig(cred).repos),
    };
    return { d, connectionsRepo, documentsRepo };
  }

  it('test_github_sync_ingests_each_file_with_external_id', async () => {
    const gh = fakeGithub({ listPaths: vi.fn(async () => [{ path: 'README.md', sha: 'a1' }, { path: 'docs/guide.md', sha: 'b1' }]) });
    const { d, connectionsRepo, documentsRepo } = githubDeps(gh);
    const id = await seedGithubConnection(connectionsRepo);
    const res = await syncConnection(d, WS, id);
    expect(res.ingested).toBe(2);
    expect(await documentsRepo.checkExternalId(WS, COL, 'o/r:README.md')).toBeDefined();
    expect(await documentsRepo.checkExternalId(WS, COL, 'o/r:docs/guide.md')).toBeDefined();
    expect((await connectionsRepo.get(WS, id))?.status).toBe('active');
  });

  it('test_github_resync_unchanged_is_noop_changed_bumps_version', async () => {
    const gh1 = fakeGithub({ listPaths: vi.fn(async () => [{ path: 'README.md', sha: 'a1' }]), download: vi.fn(async () => Buffer.from('v1')) });
    const { d, connectionsRepo, documentsRepo } = githubDeps(gh1);
    const id = await seedGithubConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    expect((await documentsRepo.checkExternalId(WS, COL, 'o/r:README.md'))?.version).toBe(1);

    const gh2 = fakeGithub({ listPaths: vi.fn(async () => [{ path: 'README.md', sha: 'a2' }]), download: vi.fn(async () => Buffer.from('v2 CHANGED')) });
    const res = await syncConnection({ ...d, connectorFactory: (_pid, cred) => createGithubConnector(gh2, parseGithubConfig(cred).repos) }, WS, id);
    expect(res.bumped).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, 'o/r:README.md'))?.version).toBe(2);
  });
});

describe('connector-sync — Salesforce (v4 M3 T2.3)', () => {
  // Config axis: tokenService returns undefined for 'salesforce'; the connector is built from
  // the raw decrypted config (real parse handled inside the worker builder — here injected fake).
  function sfDeps(sf: SalesforceClient): { d: ConnectorSyncDeps; connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>; documentsRepo: ReturnType<typeof createInMemoryDocumentsRepository> } {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    const d: ConnectorSyncDeps = {
      items, connectionsRepo,
      documentsRepo,
      vault,
      tokenService: (pid) => (pid === 'salesforce' ? undefined : fakeTokenService()),
      connectorFactory: () => createSalesforceConnector(sf, SF_ORG),
    };
    return { d, connectionsRepo, documentsRepo };
  }

  it('test_salesforce_sync_ingests_each_record_with_external_id', async () => {
    const sf = fakeSalesforce({ queryIds: vi.fn(async () => ({ records: [{ id: '001x', modstamp: 'm1' }, { id: '002y', modstamp: 'm2' }], maxModstamp: '2026-07-01T00:00:00Z' })) });
    const { d, connectionsRepo, documentsRepo } = sfDeps(sf);
    const id = await seedSalesforceConnection(connectionsRepo);
    const res = await syncConnection(d, WS, id);
    expect(res.ingested).toBe(2);
    expect(await documentsRepo.checkExternalId(WS, COL, '001x')).toBeDefined();
    expect(await documentsRepo.checkExternalId(WS, COL, '002y')).toBeDefined();
    expect((await connectionsRepo.get(WS, id))?.cursor).toBe('2026-07-01T00:00:00Z');
    expect((await connectionsRepo.get(WS, id))?.status).toBe('active');
  });

  it('test_salesforce_resync_unchanged_is_noop_changed_bumps_version', async () => {
    const sf1 = fakeSalesforce({ queryIds: vi.fn(async () => ({ records: [{ id: '001x', modstamp: 'm1' }], maxModstamp: 'm1' })), getRecordText: vi.fn(async () => 'v1') });
    const { d, connectionsRepo, documentsRepo } = sfDeps(sf1);
    const id = await seedSalesforceConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    expect((await documentsRepo.checkExternalId(WS, COL, '001x'))?.version).toBe(1);

    const sf2 = fakeSalesforce({ queryIds: vi.fn(async () => ({ records: [{ id: '001x', modstamp: 'm2' }], maxModstamp: 'm2' })), getRecordText: vi.fn(async () => 'v2 CHANGED') });
    const res = await syncConnection({ ...d, connectorFactory: () => createSalesforceConnector(sf2, SF_ORG) }, WS, id);
    expect(res.bumped).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, '001x'))?.version).toBe(2);
  });
});

describe('connector-sync — Box (v4 M4 T2.3)', () => {
  it('test_box_sync_ingests_each_file_with_external_id', async () => {
    const bx = fakeBox({ listFiles: vi.fn(async () => [{ id: 'f1', name: 'a.txt' }, { id: 'f2', name: 'b.md' }]) });
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createBoxConnector(bx) });
    const id = await seedBoxConnection(connectionsRepo);
    const res = await syncConnection(d, WS, id);
    expect(res.ingested).toBe(2);
    expect(await documentsRepo.checkExternalId(WS, COL, 'f1')).toBeDefined();
    expect((await connectionsRepo.get(WS, id))?.status).toBe('active');
  });

  it('test_box_resync_unchanged_is_noop_changed_bumps_version', async () => {
    const bx1 = fakeBox({ listFiles: vi.fn(async () => [{ id: 'f1', name: 'a.txt' }]), download: vi.fn(async () => Buffer.from('v1')) });
    const { d, connectionsRepo, documentsRepo } = deps({ connectorFactory: () => createBoxConnector(bx1) });
    const id = await seedBoxConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    expect((await documentsRepo.checkExternalId(WS, COL, 'f1'))?.version).toBe(1);
    const bx2 = fakeBox({ listFiles: vi.fn(async () => [{ id: 'f1', name: 'a.txt' }]), download: vi.fn(async () => Buffer.from('v2 CHANGED')) });
    const res = await syncConnection({ ...d, connectorFactory: () => createBoxConnector(bx2) }, WS, id);
    expect(res.bumped).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, 'f1'))?.version).toBe(2);
  });

  it('test_box_rotated_refresh_token_is_persisted', async () => {
    // Box rotates the refresh_token → the shared service returns `updated`; the sync must persist it.
    const rotatingSvc: OAuthTokenService = {
      resolveAccessToken: vi.fn(async () => ({ accessToken: 'at-2', updated: { accessToken: 'at-2', refreshToken: 'rt-ROTATED', expiresAt: Date.now() + 3_600_000 } })),
    };
    const bx = fakeBox({ listFiles: vi.fn(async () => [{ id: 'f1', name: 'a.txt' }]) });
    const { d, connectionsRepo } = deps({ connectorFactory: () => createBoxConnector(bx) }, rotatingSvc);
    const id = await seedBoxConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    // the connection's encrypted credential was updated (rotated token persisted, not the seeded 'r').
    const stored = await connectionsRepo.get(WS, id);
    const decrypted = vault.decrypt({ ciphertext: stored!.encrypted_credentials, iv: stored!.credentials_iv, tag: stored!.credentials_tag });
    expect(decrypted).toContain('rt-ROTATED');
  });

  it('test_box_revoked_token_flips_status_and_skips', async () => {
    const revokedSvc: OAuthTokenService = { resolveAccessToken: vi.fn(async () => { throw new OAuthRevokedError('box revoked', 'revoked'); }) };
    const { d, connectionsRepo } = deps({ connectorFactory: () => createBoxConnector(fakeBox()) }, revokedSvc);
    const id = await seedBoxConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    expect((await connectionsRepo.get(WS, id))?.status).toBe('revoked');
  });
});

describe('connector-sync — Zendesk (v4 M5 T2.3)', () => {
  function zdDeps(zd: ZendeskClient): { d: ConnectorSyncDeps; connectionsRepo: ReturnType<typeof createInMemoryConnectionsRepository>; documentsRepo: ReturnType<typeof createInMemoryDocumentsRepository> } {
    const connectionsRepo = createInMemoryConnectionsRepository();
    const documentsRepo = createInMemoryDocumentsRepository();
    const d: ConnectorSyncDeps = {
      items, connectionsRepo, documentsRepo, vault,
      tokenService: (pid) => (pid === 'zendesk' ? undefined : fakeTokenService()),
      connectorFactory: (_pid, cred) => { parseZendeskConfig(cred); return createZendeskConnector(zd); },
    };
    return { d, connectionsRepo, documentsRepo };
  }
  it('test_zendesk_sync_ingests_each_article_with_external_id', async () => {
    const zd = fakeZendesk({ listArticles: vi.fn(async () => [{ id: '1', title: 'T-1', updatedAt: 'u1' }, { id: '2', title: 'T-2', updatedAt: 'u1' }]) });
    const { d, connectionsRepo, documentsRepo } = zdDeps(zd);
    const id = await seedZendeskConnection(connectionsRepo);
    const res = await syncConnection(d, WS, id);
    expect(res.ingested).toBe(2);
    expect(await documentsRepo.checkExternalId(WS, COL, 'article:1')).toBeDefined();
    expect((await connectionsRepo.get(WS, id))?.status).toBe('active');
  });
  it('test_zendesk_resync_unchanged_is_noop_changed_bumps_version', async () => {
    const zd1 = fakeZendesk({ listArticles: vi.fn(async () => [{ id: '1', title: 'T-1', updatedAt: 'u1' }]), getArticle: vi.fn(async () => ({ title: 'T', bodyHtml: '<p>v1</p>' })) });
    const { d, connectionsRepo, documentsRepo } = zdDeps(zd1);
    const id = await seedZendeskConnection(connectionsRepo);
    await syncConnection(d, WS, id);
    expect((await documentsRepo.checkExternalId(WS, COL, 'article:1'))?.version).toBe(1);
    const zd2 = fakeZendesk({ listArticles: vi.fn(async () => [{ id: '1', title: 'T-1', updatedAt: 'u2' }]), getArticle: vi.fn(async () => ({ title: 'T', bodyHtml: '<p>v2 CHANGED</p>' })) });
    const res = await syncConnection({ ...d, connectorFactory: (_pid, cred) => { parseZendeskConfig(cred); return createZendeskConnector(zd2); } }, WS, id);
    expect(res.bumped).toBe(1);
    expect((await documentsRepo.checkExternalId(WS, COL, 'article:1'))?.version).toBe(2);
  });
});
