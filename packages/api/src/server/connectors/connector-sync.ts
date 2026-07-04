/**
 * M12 connector-foundation (T4.2) — the connector sync service.
 *
 * A sync run: resolve a fresh access token (refresh before expiry) → build the
 * Google Drive connector → discover sources (full first, incremental after) →
 * for each source map it to a stable `external_id` (the Drive fileId) and ingest
 * via the SHARED `resolveIngest` (M11: unchanged = no-op, changed = version
 * bump), or delete the document when the source was removed → advance the cursor
 * ONLY on success. Single-flight per connection (status guard) so a concurrent
 * job cannot double-ingest.
 *
 * Failure handling (Unbreakable Rule 8): a revoked refresh_token flips the
 * connection status (fail-closed, no retry loop); a Drive 429/5xx leaves the
 * prior cursor so the next run retries the delta.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/connector-foundation-blueprint.md D3
 */
import type { Connector } from '@usetheo/rag/connectors';
import type PgBoss from 'pg-boss';

import {
  resolveIngest,
  type DocumentVersionCreatedEmitter,
} from '../ingest/resolve-ingest.js';
import { createJsonLogger } from '../shared/logger.js';
import { sha256 } from '../shared/sha256-hash.js';
import type { ChunksRepository } from '../store/chunks-store.js';
import type { ConnectionsRepository } from '../store/connections-store.js';
import type { DocumentsRepository } from '../store/documents-store.js';

import type { CredentialVault } from './credential-vault.js';
import {
  OAuthRevokedError,
  type OAuthCredential,
  type OAuthTokenService,
} from './oauth-token-service.js';

const syncLog = createJsonLogger();

export interface ConnectorSyncDeps {
  readonly connectionsRepo: ConnectionsRepository;
  readonly documentsRepo: DocumentsRepository;
  readonly chunksRepo?: ChunksRepository | undefined;
  readonly queue?: PgBoss | undefined;
  readonly emitVersionCreated?: DocumentVersionCreatedEmitter | undefined;
  readonly vault: CredentialVault;
  /**
   * M14 (ADR-3): per-provider token service. Google + Microsoft each refresh
   * against their own endpoint, so the token service is selected by provider —
   * mirroring `connectorFactory`. `OAuthTokenService` + `resolveAccessToken` are
   * unchanged (Notion, no-refresh, routes to any service and never refreshes).
   */
  readonly tokenService: (providerId: string) => OAuthTokenService;
  /**
   * M13 generalization: builds a `Connector` for a provider + access token
   * (dispatches google-drive / notion / microsoft-365). Replaces the M12
   * Drive-specific factory — proves the `Connector` port generalizes.
   */
  readonly connectorFactory: (providerId: string, accessToken: string) => Connector;
}

export interface SyncResult {
  readonly skipped?: boolean;
  readonly ingested: number;
  readonly deleted: number;
  readonly bumped: number;
  readonly status: string;
}

/**
 * Run one sync for a connection. Returns a summary; never throws for expected
 * provider failures (they flip the connection status instead).
 */
export async function syncConnection(
  deps: ConnectorSyncDeps,
  workspaceId: string,
  connectionId: string,
): Promise<SyncResult> {
  const conn = await deps.connectionsRepo.get(workspaceId, connectionId);
  if (conn === undefined) {
    return { ingested: 0, deleted: 0, bumped: 0, status: 'not_found' };
  }
  // Single-flight + fail-closed skip (review M12-PIPE-06 + HIGH-1): an ATOMIC
  // compare-and-set claims the connection only when its status is claimable
  // (active/error). A concurrent job (status already 'syncing') OR a fail-closed
  // connection (revoked/expired — EC-1: do NOT re-attempt every trigger) fails
  // the CAS and is skipped. No TOCTOU between the read and the claim.
  const claimed = await deps.connectionsRepo.claimForSync(workspaceId, connectionId);
  if (!claimed) {
    return { skipped: true, ingested: 0, deleted: 0, bumped: 0, status: conn.status };
  }

  // Resolve a fresh access token (refresh before expiry; persist a rotation).
  let accessToken: string;
  try {
    const cred = JSON.parse(deps.vault.decrypt({
      ciphertext: conn.encrypted_credentials,
      iv: conn.credentials_iv,
      tag: conn.credentials_tag,
    })) as OAuthCredential;
    const resolved = await deps.tokenService(conn.provider_id).resolveAccessToken(cred);
    accessToken = resolved.accessToken;
    if (resolved.updated !== undefined) {
      const enc = deps.vault.encrypt(JSON.stringify(resolved.updated));
      await deps.connectionsRepo.updateCredential(workspaceId, connectionId, {
        encrypted_credentials: enc.ciphertext,
        credentials_iv: enc.iv,
        credentials_tag: enc.tag,
      });
    }
  } catch (err) {
    if (err instanceof OAuthRevokedError) {
      await deps.connectionsRepo.updateStatus(workspaceId, connectionId, err.nextStatus);
      return { ingested: 0, deleted: 0, bumped: 0, status: err.nextStatus };
    }
    await deps.connectionsRepo.updateStatus(workspaceId, connectionId, 'error');
    throw err;
  }

  const connector = deps.connectorFactory(conn.provider_id, accessToken);
  let ingested = 0;
  let deleted = 0;
  let bumped = 0;
  try {
    const { sources, nextCursor } = await connector.discover(conn.cursor ?? undefined);
    // Process one source at a time (bounds memory — EC-2).
    for await (const src of sources) {
      if (src.removed === true) {
        const existing = await deps.documentsRepo.checkExternalId(workspaceId, conn.collection_id, src.externalId);
        if (existing !== undefined) {
          await deps.documentsRepo.delete(workspaceId, existing.id);
          deleted += 1;
        }
        continue;
      }
      const content = await connector.fetch(src);
      const outcome = await resolveIngest(
        {
          repository: deps.documentsRepo,
          queue: deps.queue,
          chunksRepository: deps.chunksRepo,
          emitVersionCreated: deps.emitVersionCreated,
        },
        workspaceId,
        {
          collection_id: conn.collection_id,
          name: src.name,
          source_type: 'raw',
          source_uri: null,
          sha256_hash: sha256(content.text),
          external_id: src.externalId,
          metadata: { raw_content: content.text, connector: conn.provider_id },
        },
      );
      if (outcome.kind === 'version_bumped') bumped += 1;
      if (outcome.kind === 'created' || outcome.kind === 'version_bumped') ingested += 1;
    }
    // Advance the cursor + mark active ONLY on a fully successful run.
    await deps.connectionsRepo.updateCursor(workspaceId, connectionId, nextCursor);
    await deps.connectionsRepo.updateStatus(workspaceId, connectionId, 'active');
  } catch (err) {
    // A Drive failure (429/5xx) leaves the prior cursor for the next run.
    await deps.connectionsRepo.updateStatus(workspaceId, connectionId, 'error');
    throw err;
  }

  syncLog.info(
    { connection_id: connectionId, workspace_id: workspaceId, provider_id: conn.provider_id, ingested, deleted, bumped },
    'connector.sync.completed',
  );
  return { ingested, deleted, bumped, status: 'active' };
}
