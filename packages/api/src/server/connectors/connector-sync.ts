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
import type { Connector } from 'looprag-core/connectors';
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

/**
 * M15 — a source that existed at discovery time but is gone at fetch time (e.g. an
 * S3 object deleted between the `ListObjectsV2` page and the `GetObject`). A
 * connector's `fetch` throws this to signal "skip THIS source, keep syncing the
 * rest" — a generic per-source resilience signal (any connector may use it),
 * distinct from a real failure which fails the whole run fail-closed.
 */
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
  readonly connectionsRepo: ConnectionsRepository;
  readonly documentsRepo: DocumentsRepository;
  readonly chunksRepo?: ChunksRepository | undefined;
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
}

export interface SyncResult {
  readonly skipped?: boolean;
  readonly ingested: number;
  readonly deleted: number;
  readonly bumped: number;
  /** M15: per-source skips (a vanished / oversized / unparseable object). */
  readonly skippedSources: number;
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
    return { ingested: 0, deleted: 0, bumped: 0, skippedSources: 0, status: 'not_found' };
  }
  // Single-flight + fail-closed skip (review M12-PIPE-06 + HIGH-1): an ATOMIC
  // compare-and-set claims the connection only when its status is claimable
  // (active/error). A concurrent job (status already 'syncing') OR a fail-closed
  // connection (revoked/expired — EC-1: do NOT re-attempt every trigger) fails
  // the CAS and is skipped. No TOCTOU between the read and the claim.
  const claimed = await deps.connectionsRepo.claimForSync(workspaceId, connectionId);
  if (!claimed) {
    return { skipped: true, ingested: 0, deleted: 0, bumped: 0, skippedSources: 0, status: conn.status };
  }

  // Resolve the credential MATERIAL for the connector:
  //  - CREDENTIAL-LESS (M16 ADR-1): empty iv/tag ⇒ the blob is a PLAINTEXT config
  //    (a `web` crawl config — non-secret); skip the vault decrypt AND the token
  //    step entirely (the vault is optional for a no-credential provider).
  //  - api-key (M15): decrypt, no token step (tokenService → undefined).
  //  - OAuth: decrypt, refresh the access token before expiry (persist a rotation).
  let credentialMaterial: string;
  try {
    if (conn.credentials_iv === '' && conn.credentials_tag === '') {
      // No encryption ⇒ the stored blob IS the material (plaintext config). No vault.
      credentialMaterial = conn.encrypted_credentials;
    } else {
    if (deps.vault === undefined) {
      // A credential-bearing connection needs a vault — fail-closed on a misconfigured deploy.
      throw new Error(`connection ${connectionId} has an encrypted credential but no vault is configured`);
    }
    const decrypted = deps.vault.decrypt({
      ciphertext: conn.encrypted_credentials,
      iv: conn.credentials_iv,
      tag: conn.credentials_tag,
    });
    const oauthService = deps.tokenService(conn.provider_id);
    if (oauthService === undefined) {
      // Non-OAuth (api-key): the credential IS the material the connector needs.
      credentialMaterial = decrypted;
    } else {
      const cred = JSON.parse(decrypted) as OAuthCredential;
      const resolved = await oauthService.resolveAccessToken(cred);
      credentialMaterial = resolved.accessToken;
      if (resolved.updated !== undefined) {
        const enc = deps.vault.encrypt(JSON.stringify(resolved.updated));
        await deps.connectionsRepo.updateCredential(workspaceId, connectionId, {
          encrypted_credentials: enc.ciphertext,
          credentials_iv: enc.iv,
          credentials_tag: enc.tag,
        });
      }
    }
    }
  } catch (err) {
    if (err instanceof OAuthRevokedError) {
      await deps.connectionsRepo.updateStatus(workspaceId, connectionId, err.nextStatus);
      return { ingested: 0, deleted: 0, bumped: 0, skippedSources: 0, status: err.nextStatus };
    }
    await deps.connectionsRepo.updateStatus(workspaceId, connectionId, 'error');
    throw err;
  }

  let ingested = 0;
  let deleted = 0;
  let bumped = 0;
  let skippedSources = 0;
  try {
    // Build the connector INSIDE the try: for a non-OAuth provider the factory parses
    // the raw credential and can throw on a corrupt stored blob — that must flip the
    // status to 'error', never leave the connection wedged in 'syncing' (the claim
    // already set 'syncing'; an uncaught throw here would freeze it there forever).
    const connector = deps.connectorFactory(conn.provider_id, credentialMaterial);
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
      let content;
      try {
        content = await connector.fetch(src);
      } catch (err) {
        // M15: a source that vanished between discovery and fetch is skipped (the
        // sweep continues); any other error propagates and fails the run fail-closed.
        if (err instanceof SourceUnavailableError) {
          skippedSources += 1;
          syncLog.info(
            { connection_id: connectionId, workspace_id: workspaceId, external_id: src.externalId },
            'connector.sync.source_skipped',
          );
          continue;
        }
        throw err;
      }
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
          // M4 — connector ingest is text; default to the cheap `fast` tier.
          // #104 — thread the connector's image-only-PDF signal into the document metadata.
          metadata: {
            raw_content: content.text,
            connector: conn.provider_id,
            ingest_mode: 'fast',
            ...(content.ocr_gap === true ? { ocr_gap: true } : {}),
          },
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
    { connection_id: connectionId, workspace_id: workspaceId, provider_id: conn.provider_id, ingested, deleted, bumped, skipped_sources: skippedSources },
    'connector.sync.completed',
  );
  return { ingested, deleted, bumped, skippedSources, status: 'active' };
}
