/**
 * One run of a connection: it lists the source, brings what is new or changed, and removes what is gone.
 *
 * - One run at a time for each connection. A run that dies lets go of it after `SYNC_LEASE_MS`.
 * - An item that cannot be read does not stop the run. It is kept with the reason, and tried again (#379).
 * - A refused access, a rate limit or a source that is down does stop it. The cursor stays where it was.
 * - An item is only removed when the source says so, or when a complete listing no longer has it and the
 *   source confirms (#378).
 * - With `readable_by` = `source`, who reads each item is written before anything else is read, so an access
 *   that was taken away ends even when the rest of the run fails (#380).
 */
import type { ConnectionFailure, ConnectionItemFailure } from 'looprag-contract/connector';
import type { Connector, ItemReaders, SourceRef } from 'looprag-core/connectors';
import type PgBoss from 'pg-boss';

import {
  resolveIngest,
  type DocumentVersionCreatedEmitter,
} from '../ingest/resolve-ingest.js';
import { FileParseError } from '../ingest/file-to-text.js';
import { isPassingFailure } from '../queue/ingest-recovery.js';
import { createJsonLogger } from '../shared/logger.js';
import { sha256 } from '../shared/sha256-hash.js';
import type { ConnectionItems, ItemCounts, StoredItem } from '../store/connection-items.js';
import { SYNC_LEASE_MS, type Connection, type ConnectionsRepository } from '../store/connections-store.js';
import { isRestrictedDocumentKey, NOBODY, restrictedDocumentKey, type DocumentReaders } from '../store/document-readers.js';
import type { DocumentsRepository } from '../store/documents-store.js';

import { credentialBinding, type CredentialVault } from './credential-vault.js';
import { ORIGIN_KEYS, originMetadata, type OriginMetadata } from './source-origin.js';
import {
  OAuthRevokedError,
  type OAuthCredential,
  type OAuthTokenService,
} from './oauth-token-service.js';

const syncLog = createJsonLogger();

/** This item cannot be read, and the others still can. The cause tells why; without one it is gone. */
export class SourceUnavailableError extends Error {
  readonly externalId: string;
  constructor(externalId: string, cause?: unknown) {
    super(`source unavailable at fetch time: ${externalId}`);
    this.name = 'SourceUnavailableError';
    this.externalId = externalId;
    if (cause !== undefined) this.cause = cause;
  }
}

export interface ConnectorSyncDeps {
  /** What the connection has read before. */
  readonly items: ConnectionItems;
  /** Needed by a connection with `readable_by` = `source`. */
  readonly documentReaders?: DocumentReaders | undefined;
  readonly connectionsRepo: ConnectionsRepository;
  readonly documentsRepo: DocumentsRepository;
  readonly queue?: PgBoss | undefined;
  readonly emitVersionCreated?: DocumentVersionCreatedEmitter | undefined;
  /**
   * M16: the credential vault is OPTIONAL — a credential-less (`web`) connection
   * (empty iv/tag) never touches it, so a web-only deployment needs no vault. A
   * credential-bearing connection in a vault-less deployment fails-closed at sync
   * time (a misconfiguration).
   */
  readonly vault?: CredentialVault | undefined;
  /**
   * M14 (ADR-3) + M15 (ADR-1): per-provider token service. OAuth providers
   * (google-drive / notion / microsoft-365) return a service; a NON-OAuth
   * provider (s3, api-key) returns `undefined` → the OAuth token step is SKIPPED
   * and the connector receives the raw decrypted credential. The composition root
   * (`buildTokenServiceFor`) upholds `undefined` ⟺ an intrinsically non-OAuth
   * (api-key) provider — an OAuth provider with no configured service THROWS there
   * rather than returning `undefined`, so this signal is unambiguous.
   */
  readonly tokenService: (providerId: string) => OAuthTokenService | undefined;
  /**
   * M13/M15: builds a `Connector` for a provider + credential MATERIAL — a
   * resolved access token for OAuth providers, or the raw decrypted credential
   * JSON for api-key providers (s3). Dispatches google-drive / notion /
   * microsoft-365 / s3.
   */
  readonly connectorFactory: (providerId: string, credentialMaterial: string) => Connector;
  /** Whether to save who wrote each item (default yes). */
  readonly authors?: boolean;
}

export interface SyncOptions {
  /** Reads again only the items that failed. */
  readonly onlyFailed?: boolean;
}

export interface SyncResult {
  readonly skipped?: boolean;
  readonly ingested: number;
  readonly deleted: number;
  readonly bumped: number;
  /** Items that could not be brought in this run. */
  readonly failed: number;
  readonly status: string;
}

/** A source without a feed of removals is listed whole this often. */
const COMPLETE_LISTING_EVERY_MS = 24 * 60 * 60 * 1000;
/** How often a run that goes on reads again who can read what. */
const READERS_EVERY_MS = 60 * 60 * 1000;
/** So many items in a row that the source refuses or does not answer: the problem is the source. */
const FAILURES_IN_A_ROW = 5;
const PAGE = 200;

const CONNECTION_FAILURES = {
  access_refused: 'The source refused the access, or is no longer there. Check the connection if this goes on.',
  rate_limited: 'The source asked to wait. The next run goes on from here.',
  source_unavailable: 'The source did not answer. The next run goes on from here.',
  internal_error: 'The run stopped with an error. The log of the worker has the reason.',
} as const satisfies Record<ConnectionFailure['code'], string>;

const READ_FAILURES = {
  not_found: 'The source no longer has this item, or no longer shares it.',
  access_refused: 'The source refused the access to this item.',
  unreadable: 'The file is damaged, protected or of a kind that has no text.',
  too_large: 'The file is larger than the limit.',
  source_unavailable: 'The source did not give this item. The next run tries again.',
  internal_error: 'This item could not be read. The log of the worker has the reason.',
} as const satisfies Record<ConnectionItemFailure['code'], string>;

const TOO_LARGE_ERRORS = new Set(['S3ObjectTooLargeError', 'PageTooLargeError', 'DriveFileTooLargeError']);

/** What happened, by the error of the provider. The text of the error stays in the log: it can have a credential. */
function classify(error: unknown): ConnectionItemFailure['code'] | 'login_refused' | 'rate_limited' {
  if (error instanceof SourceUnavailableError) return error.cause === undefined ? 'not_found' : classify(error.cause);
  if (error instanceof FileParseError) return 'unreadable';
  if (!(error instanceof Error)) return 'internal_error';
  if (TOO_LARGE_ERRORS.has(error.name)) return 'too_large';
  if (error.name === 'S3ObjectNotFoundError') return 'not_found';
  const { status, code, fatal, skippable } = error as { status?: unknown; code?: unknown; fatal?: unknown; skippable?: unknown };
  if (code === 'UNSUPPORTED_ENCODING') return 'unreadable';
  if (status === 401 || fatal === true) return 'login_refused';
  if (status === 429) return 'rate_limited';
  if (status === 404 || status === 410 || skippable === true) return 'not_found';
  if (status === 403) return 'access_refused';
  if ((typeof status === 'number' && status >= 500) || isPassingFailure(error)) return 'source_unavailable';
  return 'internal_error';
}

function toConnectionFailure(error: unknown): ConnectionFailure {
  const found = classify(error);
  const code =
    found === 'login_refused' || found === 'access_refused' || found === 'not_found'
      ? 'access_refused'
      : found === 'rate_limited' || found === 'source_unavailable'
        ? found
        : 'internal_error';
  return { code, message: CONNECTION_FAILURES[code] };
}

/** Another run took the connection, so this one must not write anything else. */
class SyncLostError extends Error {
  override readonly name = 'SyncLostError';
}

/** The credential as the connector takes it: a plain configuration, a key, or an access token still valid. */
async function openCredential(deps: ConnectorSyncDeps, conn: Connection): Promise<string> {
  if (conn.credentials_iv === '' && conn.credentials_tag === '') return conn.encrypted_credentials;
  if (deps.vault === undefined) {
    throw new Error(`connection ${conn.id} has an encrypted credential but no vault is configured`);
  }
  const boundTo = credentialBinding(conn.readable_by);
  const decrypted = deps.vault.decrypt({
    ciphertext: conn.encrypted_credentials,
    iv: conn.credentials_iv,
    tag: conn.credentials_tag,
  }, boundTo);
  const oauthService = deps.tokenService(conn.provider_id);
  if (oauthService === undefined) return decrypted;
  const resolved = await oauthService.resolveAccessToken(JSON.parse(decrypted) as OAuthCredential);
  if (resolved.updated !== undefined) {
    const enc = deps.vault.encrypt(JSON.stringify(resolved.updated), boundTo);
    await deps.connectionsRepo.updateCredential(conn.workspace_id, conn.id, {
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });
  }
  return resolved.accessToken;
}

/** Runs a connection once. It throws when the run stops, and the connection then says why. */
export async function syncConnection(
  deps: ConnectorSyncDeps,
  workspaceId: string,
  connectionId: string,
  options: SyncOptions = {},
): Promise<SyncResult> {
  const nothing = { ingested: 0, deleted: 0, bumped: 0, failed: 0 };
  const conn = await deps.connectionsRepo.get(workspaceId, connectionId);
  if (conn === undefined) return { ...nothing, status: 'not_found' };
  const runId = await deps.connectionsRepo.claimForSync(workspaceId, connectionId);
  if (runId === null) return { ...nothing, skipped: true, status: conn.status };

  const lease = { lost: false };
  const heartbeat = setInterval(() => {
    deps.connectionsRepo.renewSync(workspaceId, connectionId, runId).then(
      (renewed) => (lease.lost = !renewed),
      // The database did not answer. The lease is longer than this, so the next beat tries again.
      () => undefined,
    );
  }, SYNC_LEASE_MS / 5);
  heartbeat.unref();

  const run = createRun(deps, conn, lease);
  const finish = async (outcome: Omit<Parameters<ConnectionsRepository['finishSync']>[3], keyof ItemCounts>): Promise<void> =>
    deps.connectionsRepo.finishSync(workspaceId, connectionId, runId, { ...outcome, ...(await deps.items.count(connectionId)) });
  try {
    const connector = deps.connectorFactory(conn.provider_id, await openCredential(deps, conn));
    if (conn.readable_by === 'source') await run.readReaders(connector);
    if (options.onlyFailed === true) {
      await run.readFailedAgain(connector);
      // The source was not listed, so why the last listing stopped is still true.
      await finish({ status: conn.failure === null ? 'active' : 'error', failure: conn.failure });
    } else {
      const { nextCursor, wasComplete } = await run.readSource(connector);
      await finish({
        status: 'active', failure: null, cursor: nextCursor, synced: true,
        ...(wasComplete ? { listed_at: run.start } : {}),
      });
    }
  } catch (err) {
    if (err instanceof SyncLostError) return { ...run.totals, skipped: true, status: 'syncing' };
    if (err instanceof OAuthRevokedError) {
      await finish({ status: err.nextStatus, failure: { code: 'access_refused', message: CONNECTION_FAILURES.access_refused } });
      return { ...run.totals, status: err.nextStatus };
    }
    const failure = toConnectionFailure(err);
    await finish({ status: 'error', failure });
    syncLog.warn(
      { connection_id: connectionId, workspace_id: workspaceId, provider_id: conn.provider_id, code: failure.code, ...run.totals },
      'connector.sync.stopped',
    );
    throw err;
  } finally {
    clearInterval(heartbeat);
  }
  syncLog.info(
    { connection_id: connectionId, workspace_id: workspaceId, provider_id: conn.provider_id, ...run.totals },
    'connector.sync.completed',
  );
  return { ...run.totals, status: 'active' };
}

interface Run {
  readonly start: Date;
  readonly totals: { ingested: number; deleted: number; bumped: number; failed: number };
  readReaders(connector: Connector): Promise<void>;
  readSource(connector: Connector): Promise<{ readonly nextCursor: string; readonly wasComplete: boolean }>;
  readFailedAgain(connector: Connector): Promise<void>;
}

function createRun(deps: ConnectorSyncDeps, conn: Connection, lease: { readonly lost: boolean }): Run {
  const { items } = deps;
  const authors = deps.authors !== false;
  const start = new Date();
  const totals = { ingested: 0, deleted: 0, bumped: 0, failed: 0 };
  let failuresInARow = 0;
  /** A part of the source did not answer, so what is missing from the listing can be there. */
  let sourceFaltered = false;
  /** Who reads each item. Undefined when everybody in the workspace does. */
  let readers: ReadonlyMap<string, ItemReaders> | undefined;

  let readersReadAt = 0;

  const documentKey = (externalId: string): string =>
    conn.readable_by === 'source' ? restrictedDocumentKey(conn.id, externalId) : externalId;

  async function readReaders(connector: Connector): Promise<void> {
    if (connector.listReaders === undefined || deps.documentReaders === undefined) {
      throw new Error(`the readers of ${conn.provider_id} cannot be read`);
    }
    const asked = new Date();
    const listed = await connector.listReaders();
    if (lease.lost) throw new SyncLostError();
    await deps.documentReaders.refresh(conn, listed, asked);
    readers = listed;
    readersReadAt = asked.getTime();
  }

  /** The id of a document of a restricted connection, which another source gives for an item of its own. */
  const isOfAnother = (externalId: string): boolean => conn.readable_by !== 'source' && isRestrictedDocumentKey(externalId);

  async function keepFailure(item: SourceRef, failure: ConnectionItemFailure, error: unknown): Promise<void> {
    totals.failed += 1;
    await items.save(conn.id, item, failure, start);
    syncLog.info(
      {
        connection_id: conn.id, workspace_id: conn.workspace_id, external_id: item.externalId, step: failure.step, code: failure.code,
        error_name: error instanceof Error ? error.name : typeof error,
      },
      'connector.sync.item_failed',
    );
  }

  const describe = (externalId: string, set: OriginMetadata, remove: readonly string[]): Promise<void> =>
    deps.documentsRepo.describe(conn.workspace_id, conn.collection_id, externalId, { set, remove });

  /** The listing says where an item is even when its text did not change. What only the text tells stays. */
  async function describeUnchanged(item: SourceRef): Promise<void> {
    if (isOfAnother(item.externalId)) return;
    await describe(documentKey(item.externalId), originMetadata(item, undefined, authors), authors ? [] : ['source_author']);
  }

  async function bring(connector: Connector, item: SourceRef): Promise<void> {
    if (lease.lost) throw new SyncLostError();
    // A first run can take longer than a list of readers is good for.
    if (readers !== undefined && Date.now() - readersReadAt > READERS_EVERY_MS) await readReaders(connector);
    let content;
    try {
      if (item.error !== undefined) throw item.error;
      content = await connector.fetch(item);
      failuresInARow = 0;
    } catch (err) {
      const code = classify(err);
      if (code === 'login_refused' || code === 'rate_limited') throw err;
      await keepFailure(item, { step: 'read', code, message: READ_FAILURES[code] }, err);
      if (code === 'source_unavailable') sourceFaltered = true;
      // A listing that brings errors is still a source that answers.
      if (item.error !== undefined) return;
      failuresInARow = code === 'source_unavailable' || code === 'access_refused' ? failuresInARow + 1 : 0;
      if (failuresInARow === FAILURES_IN_A_ROW) throw err;
      return;
    }
    if (isOfAnother(item.externalId)) {
      return keepFailure(item, { step: 'save', code: 'internal_error', message: 'The id of this item is reserved.' }, 'reserved_external_id');
    }
    if (conn.readable_by === 'source' && readers === undefined) throw new Error('the readers of a restricted connection were not read');
    const externalId = documentKey(item.externalId);
    let outcome;
    try {
      outcome = await resolveIngest(
        { repository: deps.documentsRepo, queue: deps.queue, emitVersionCreated: deps.emitVersionCreated },
        conn.workspace_id,
        {
          collection_id: conn.collection_id,
          name: item.name,
          source_type: 'raw',
          source_uri: null,
          // Equal text shares one document, which would give a restricted item the readers of another. No text that
          // somebody sends has a hash like this one, so a conflict cannot confirm a guess.
          sha256_hash: readers === undefined ? sha256(content.text) : `restricted:${sha256(`${externalId}\n${content.text}`)}`,
          external_id: externalId,
          ...(readers === undefined
            ? {}
            : { restricted: { connection_id: conn.id, external_id: item.externalId, ...(readers.get(item.externalId) ?? NOBODY) } }),
          // Connector content is text already, so the cheap tier is enough.
          metadata: {
            raw_content: content.text,
            connector: conn.provider_id,
            ...originMetadata(item, content, authors),
            ingest_mode: 'fast',
            ...(content.ocr_gap === true ? { ocr_gap: true } : {}),
            ...(content.page_starts === undefined ? {} : { page_starts: content.page_starts }),
          },
        },
      );
    } catch (err) {
      // The database or the queue does not answer, and it would not for the next item either.
      if (isPassingFailure(err)) throw err;
      return keepFailure(item, { step: 'save', code: 'internal_error', message: 'This item could not be saved. The log of the worker has the reason.' }, err);
    }
    if (outcome.kind === 'collection_not_found') throw new Error(`collection ${conn.collection_id} does not exist`);
    if (outcome.kind === 'deleting_conflict') {
      return keepFailure(item, { step: 'save', code: 'internal_error', message: 'The document was being removed. The next run tries again.' }, outcome.kind);
    }
    if (outcome.kind === 'cached' && outcome.document.external_id === externalId) {
      await describe(externalId, originMetadata(item, content, authors), ORIGIN_KEYS);
    }
    if (outcome.kind === 'version_bumped') totals.bumped += 1;
    if (outcome.kind !== 'cached') totals.ingested += 1;
    // The same text as another item has no document of its own. Without a version it is read again, and gets
    // one when the other item leaves the source.
    const { name, mimeType } = item;
    await items.save(
      conn.id, outcome.document.external_id === externalId ? item : { externalId: item.externalId, name, mimeType }, null, start,
    );
  }

  async function remove(externalId: string): Promise<void> {
    if (lease.lost) throw new SyncLostError();
    if (conn.readable_by === 'source' || !(isOfAnother(externalId) || (await items.isInAnother(conn.id, externalId)))) {
      const document = await deps.documentsRepo.checkExternalId(conn.workspace_id, conn.collection_id, documentKey(externalId));
      if (document !== undefined) {
        await deps.documentsRepo.delete(conn.workspace_id, document.id);
        totals.deleted += 1;
      }
    }
    await items.forget(conn.id, externalId);
  }

  /**
   * A listing can miss an item that changed place while it was read, so one that is missing is asked for by
   * itself. If the source still gives it, it only leaves when the next complete listing misses it too.
   */
  async function isGone(connector: Connector, item: StoredItem, seenAt: Date): Promise<boolean> {
    try {
      await connector.fetch(item);
      return !sourceFaltered && conn.last_listed_at !== null && seenAt < new Date(conn.last_listed_at);
    } catch (err) {
      const code = classify(err);
      if (code === 'login_refused' || code === 'rate_limited') throw err;
      return code === 'not_found';
    }
  }

  async function removeMissing(connector: Connector): Promise<void> {
    let after: string | undefined;
    for (;;) {
      const page = await items.missing(conn.id, start, PAGE, after);
      for (const item of page) if (await isGone(connector, item, item.seenAt)) await remove(item.externalId);
      if (page.length < PAGE) return;
      after = page.at(-1)?.externalId;
    }
  }

  async function readFailedAgain(connector: Connector): Promise<void> {
    let after: string | undefined;
    for (;;) {
      const page = await items.failed(conn.id, PAGE, after);
      for (const item of page) await bring(connector, item);
      if (page.length < PAGE) return;
      after = page.at(-1)?.externalId;
    }
  }

  /** What failed before and may pass now. The listing of a run by changes does not have it again. */
  async function retryEarlierFailures(connector: Connector): Promise<void> {
    let after: string | undefined;
    for (;;) {
      const page = await items.failed(conn.id, PAGE, after);
      for (const item of page) {
        if (item.failure.code === 'unreadable' || item.failure.code === 'too_large' || item.seenAt >= start) continue;
        await bring(connector, item);
      }
      if (page.length < PAGE) return;
      after = page.at(-1)?.externalId;
    }
  }

  return {
    start,
    totals,
    readReaders,
    readFailedAgain,
    async readSource(connector) {
      const listedAt = conn.last_listed_at === null ? 0 : Date.parse(conn.last_listed_at);
      const listAll = connector.reportsRemovals !== true && start.getTime() - listedAt >= COMPLETE_LISTING_EVERY_MS;
      const { sources, nextCursor, isComplete } = await connector.discover(listAll ? undefined : (conn.cursor ?? undefined));
      // One at a time, which bounds the memory.
      for await (const item of sources) {
        if (item.removed === true) await remove(item.externalId);
        else if (item.error !== undefined || !(await items.isUnchanged(conn.id, item, start))) await bring(connector, item);
        else await describeUnchanged(item);
      }
      const wasComplete = isComplete?.() === true;
      if (wasComplete) await removeMissing(connector);
      else await retryEarlierFailures(connector);
      return { nextCursor, wasComplete };
    },
  };
}
