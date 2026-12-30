/**
 * M12 connector-foundation (T4.3) — connector API routes.
 *
 *  - POST /v1/connectors/google-drive/connect — create a connection from an
 *    OAuth refresh_token (the app secret + browser redirect live at the edge /
 *    env per ADR D2). The token is encrypted via the vault BEFORE persistence;
 *    the response NEVER echoes it.
 *  - POST /v1/connectors/:id/sync — enqueue a CONNECTOR_SYNC job.
 *
 * Both routes are scope-gated `rag:write` (a read key is 403). The connection
 * is stamped with the Principal's workspace — never the request body.
 */
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import type PgBoss from 'pg-boss';

import { credentialBinding, type CredentialVault } from '../connectors/credential-vault.js';
import { serializeGithubConfig } from '../connectors/github-connector.js';
import type { OAuthCredential } from '../connectors/oauth-token-service.js';
import { serializeS3Config } from '../connectors/s3-client.js';
import { isSalesforceUrl } from '../connectors/salesforce-client.js';
import { serializeSalesforceConfig } from '../connectors/salesforce-connector.js';
import { assertPublicUrl, SsrfBlockedError } from '../connectors/ssrf-guard.js';
import { serializeZendeskConfig } from '../connectors/zendesk-connector.js';
import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import { CONNECTOR_SYNC_SEND_OPTIONS, JOB_NAMES } from '../queue/queue.js';
import type { CollectionsRepository } from '../store/collections-store.js';
import type { ConnectionsRepository, Connection } from '../store/connections-store.js';

import { MAX_EMAIL_LENGTH, readJsonBody } from './_internal/helpers.js';

export interface ConnectorsRoutesDeps {
  readonly connectionsRepo: ConnectionsRepository;
  /** M12 (review M12-SEC-01): undefined in a pool-backed app with no vault key →
   * the connect route fails closed (503) rather than encrypt under a fake key. */
  readonly vault?: CredentialVault | undefined;
  /** M12 (review M12-SEC-02): validate the target collection belongs to the caller. */
  readonly collectionsRepo?: CollectionsRepository | undefined;
  readonly queue?: PgBoss | undefined;
}

interface ConnectBody {
  readonly collection_id?: unknown;
  /** Google Drive only (#380). */
  readonly readable_by?: unknown;
  readonly refresh_token?: unknown;
  /** M13: Notion's long-lived access token (Notion has no refresh_token). */
  readonly token?: unknown;
  /** M15: Amazon S3 static-credential + bucket config (non-OAuth). */
  readonly access_key_id?: unknown;
  readonly secret_access_key?: unknown;
  readonly session_token?: unknown;
  readonly region?: unknown;
  readonly bucket?: unknown;
  readonly prefix?: unknown;
  /** M16: Web-crawler config (no credential). */
  readonly seed_url?: unknown;
  readonly max_depth?: unknown;
  readonly max_pages?: unknown;
  /** M17: Slack bot token (`xoxb-…`, long-lived, no refresh). */
  readonly bot_token?: unknown;
  /** ROADMAP-v4 M2: GitHub repo list (`["owner/repo", …]`) synced with the static `token`. */
  readonly repos?: unknown;
  /** ROADMAP-v4 M3: Salesforce per-org instance URL + the sObject + text fields to sync. */
  readonly instance_url?: unknown;
  readonly object?: unknown;
  readonly fields?: unknown;
  /** ROADMAP-v4 M5: Zendesk subdomain + email + API token (Basic auth). */
  readonly subdomain?: unknown;
  readonly email?: unknown;
  readonly api_token?: unknown;
}

/** M16 crawl-config ceilings (a runaway crawl is a resource-exhaustion bug). */
const WEB_MAX_DEPTH_CAP = 5;
const WEB_MAX_PAGES_CAP = 500;
const WEB_DEFAULT_DEPTH = 2;
const WEB_DEFAULT_PAGES = 50;

/** Coerce an optional numeric body field to an int within [min, max], or the default. */
function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? Math.floor(value) : fallback;
  if (Number.isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/** Far-future expiry so the OAuth service never refreshes a no-refresh (Notion) token. */
const NO_REFRESH_EXPIRY = Number.MAX_SAFE_INTEGER;

/** Present a connection WITHOUT the encrypted-credential columns (never leak tokens). */
export function presentConnection(conn: Connection): Record<string, unknown> {
  return {
    id: conn.id,
    workspace_id: conn.workspace_id,
    collection_id: conn.collection_id,
    provider_id: conn.provider_id,
    status: conn.status,
    cursor: conn.cursor,
    sync_interval_minutes: conn.sync_interval_minutes,
    next_sync_at: conn.next_sync_at,
    last_synced_at: conn.last_synced_at,
    failure: conn.failure,
    item_count: conn.item_count,
    failed_item_count: conn.failed_item_count,
    readable_by: conn.readable_by,
    readers_confirmed_at: conn.readers_confirmed_at,
    unknown_reader_count: conn.unknown_reader_count,
    created_at: conn.created_at,
    updated_at: conn.updated_at,
  };
}

export function registerConnectorsRoutes(app: OpenAPIHono, deps: ConnectorsRoutesDeps): void {
  // Refused and not ignored: whoever asked would think that only some people find what it brings (#380).
  app.post('/v1/connectors/:provider/connect', async (c, next) => {
    const { readable_by: readableBy } = await readJsonBody<ConnectBody>(c);
    if (c.req.param('provider') !== 'google-drive' && readableBy !== undefined && readableBy !== 'workspace') {
      return c.json({ error: 'invalid_readable_by', detail: 'only google-drive can keep the readers of the source' }, 422);
    }
    return next();
  });

  app.post('/v1/connectors/google-drive/connect', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    // Fail-closed (review M12-SEC-01): no vault key configured → refuse to accept
    // credentials rather than encrypt them under a predictable key.
    if (deps.vault === undefined) {
      return c.json(
        { error: 'connector_vault_unconfigured', detail: 'CONNECTOR_VAULT_KEY is not configured' },
        503,
      );
    }
    const body = await readJsonBody<ConnectBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    if (typeof body.refresh_token !== 'string' || body.refresh_token === '') {
      return c.json({ error: 'invalid_refresh_token', detail: 'a Google OAuth refresh_token is required' }, 422);
    }
    const { readable_by: readableBy = 'workspace' } = body;
    if (readableBy !== 'workspace' && readableBy !== 'source') {
      return c.json({ error: 'invalid_readable_by', detail: 'readable_by is workspace or source' }, 422);
    }
    // Validate collection ownership (review M12-SEC-02): the collection must
    // belong to the caller's workspace (defense-in-depth against binding a
    // connector to a foreign collection id).
    if (deps.collectionsRepo !== undefined) {
      const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
      if (collection === undefined) {
        return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
      }
    }
    // Store an initial credential with an expired access token so the FIRST sync
    // refreshes it (the connect flow only carries the long-lived refresh_token).
    const cred: OAuthCredential = { accessToken: '', refreshToken: body.refresh_token, expiresAt: 0 };
    const enc = deps.vault.encrypt(JSON.stringify(cred), credentialBinding(readableBy));
    const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
      collection_id: body.collection_id,
      provider_id: 'google-drive',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
      readable_by: readableBy,
    });
    return c.json(presentConnection(conn), 201);
  });

  // ROADMAP-v4 M4: Box connect. OAuth2-refresh (rotating refresh_token) — the connect flow
  // carries the long-lived refresh_token; the first sync refreshes. Never echoed (Rule 8).
  app.post('/v1/connectors/box/connect', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    if (deps.vault === undefined) {
      return c.json({ error: 'connector_vault_unconfigured', detail: 'CONNECTOR_VAULT_KEY is not configured' }, 503);
    }
    const body = await readJsonBody<ConnectBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    if (typeof body.refresh_token !== 'string' || body.refresh_token === '') {
      return c.json({ error: 'invalid_refresh_token', detail: 'a Box OAuth refresh_token is required' }, 422);
    }
    if (deps.collectionsRepo !== undefined) {
      const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
      if (collection === undefined) return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
    }
    const cred: OAuthCredential = { accessToken: '', refreshToken: body.refresh_token, expiresAt: 0 };
    const enc = deps.vault.encrypt(JSON.stringify(cred));
    const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
      collection_id: body.collection_id, provider_id: 'box',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });
    return c.json(presentConnection(conn), 201);
  });

  // ROADMAP-v4 M5: Zendesk connect. The api-key axis (like GitHub) — a `{subdomain, email,
  // apiToken}` config blob (Basic auth). The API token is encrypted at rest, never echoed.
  app.post('/v1/connectors/zendesk/connect', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    if (deps.vault === undefined) {
      return c.json({ error: 'connector_vault_unconfigured', detail: 'CONNECTOR_VAULT_KEY is not configured' }, 503);
    }
    const body = await readJsonBody<ConnectBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    const SUBDOMAIN = /^[A-Za-z0-9-]+$/;
    if (typeof body.subdomain !== 'string' || !SUBDOMAIN.test(body.subdomain)) {
      return c.json({ error: 'invalid_subdomain', detail: 'a valid Zendesk subdomain is required' }, 422);
    }
    // The email is interpolated into the Basic-auth string `{email}/token:{apiToken}`; a `/` or `:`
    // in it would corrupt the credential (review HIGH-1) — require a basic `x@y` shape without them.
    // Neither side may hold an `@`: when they could, a run of `@` backtracked quadratically on the
    // shared event loop (#321). The length check runs first and bounds the regex as well.
    const EMAIL = /^[^\s/:@]+@[^\s/:@]+$/;
    if (typeof body.email !== 'string' || body.email.length > MAX_EMAIL_LENGTH || !EMAIL.test(body.email)) {
      return c.json({ error: 'invalid_email', detail: 'a valid Zendesk account email is required' }, 422);
    }
    if (typeof body.api_token !== 'string' || body.api_token === '') {
      return c.json({ error: 'invalid_api_token', detail: 'a Zendesk API token is required' }, 422);
    }
    if (deps.collectionsRepo !== undefined) {
      const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
      if (collection === undefined) return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
    }
    const enc = deps.vault.encrypt(serializeZendeskConfig({ subdomain: body.subdomain, email: body.email, apiToken: body.api_token }));
    const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
      collection_id: body.collection_id, provider_id: 'zendesk',
      encrypted_credentials: enc.ciphertext, credentials_iv: enc.iv, credentials_tag: enc.tag,
    });
    return c.json(presentConnection(conn), 201);
  });

  // ROADMAP-v4 M0: Dropbox connect. Same OAuth2-refresh shape as Google Drive — the
  // connect flow carries the long-lived refresh_token; the first sync refreshes the
  // access token. The token is encrypted before persistence and never echoed (Rule 8).
  app.post('/v1/connectors/dropbox/connect', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    if (deps.vault === undefined) {
      return c.json(
        { error: 'connector_vault_unconfigured', detail: 'CONNECTOR_VAULT_KEY is not configured' },
        503,
      );
    }
    const body = await readJsonBody<ConnectBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    if (typeof body.refresh_token !== 'string' || body.refresh_token === '') {
      return c.json({ error: 'invalid_refresh_token', detail: 'a Dropbox OAuth refresh_token is required' }, 422);
    }
    if (deps.collectionsRepo !== undefined) {
      const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
      if (collection === undefined) {
        return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
      }
    }
    const cred: OAuthCredential = { accessToken: '', refreshToken: body.refresh_token, expiresAt: 0 };
    const enc = deps.vault.encrypt(JSON.stringify(cred));
    const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
      collection_id: body.collection_id,
      provider_id: 'dropbox',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });
    return c.json(presentConnection(conn), 201);
  });

  // ROADMAP-v4 M1: Gmail connect. Same OAuth2-refresh shape as Google Drive (reuses the
  // Google OAuth app) — the connect flow carries the long-lived refresh_token; the first
  // sync refreshes the access token. Encrypted before persistence, never echoed (Rule 8).
  app.post('/v1/connectors/gmail/connect', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    if (deps.vault === undefined) {
      return c.json(
        { error: 'connector_vault_unconfigured', detail: 'CONNECTOR_VAULT_KEY is not configured' },
        503,
      );
    }
    const body = await readJsonBody<ConnectBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    if (typeof body.refresh_token !== 'string' || body.refresh_token === '') {
      return c.json({ error: 'invalid_refresh_token', detail: 'a Google OAuth refresh_token is required' }, 422);
    }
    if (deps.collectionsRepo !== undefined) {
      const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
      if (collection === undefined) {
        return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
      }
    }
    const cred: OAuthCredential = { accessToken: '', refreshToken: body.refresh_token, expiresAt: 0 };
    const enc = deps.vault.encrypt(JSON.stringify(cred));
    const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
      collection_id: body.collection_id,
      provider_id: 'gmail',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });
    return c.json(presentConnection(conn), 201);
  });

  // ROADMAP-v4 M3: Salesforce connect. The config axis (like S3/GitHub) — a `{refreshToken,
  // instanceUrl, object, fields}` blob; the client self-refreshes. Token never echoed.
  app.post('/v1/connectors/salesforce/connect', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    if (deps.vault === undefined) {
      return c.json({ error: 'connector_vault_unconfigured', detail: 'CONNECTOR_VAULT_KEY is not configured' }, 503);
    }
    const body = await readJsonBody<ConnectBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    if (typeof body.refresh_token !== 'string' || body.refresh_token === '') {
      return c.json({ error: 'invalid_refresh_token', detail: 'a Salesforce refresh_token is required' }, 422);
    }
    if (typeof body.instance_url !== 'string' || !isSalesforceUrl(body.instance_url)) {
      return c.json({ error: 'invalid_instance_url', detail: 'an https address that ends in .salesforce.com is required' }, 422);
    }
    // object + field names are interpolated into SOQL — restrict to the SOQL identifier charset
    // at the boundary (defense-in-depth vs injection, even though this is admin-only rag:write input).
    const SF_OBJECT = /^[A-Za-z0-9_]+$/;
    const SF_FIELD = /^[A-Za-z0-9_.]+$/; // dot allows relationship fields (e.g. Account.Name)
    if (typeof body.object !== 'string' || !SF_OBJECT.test(body.object)) {
      return c.json({ error: 'invalid_object', detail: 'a valid Salesforce sObject name is required' }, 422);
    }
    if (!Array.isArray(body.fields) || body.fields.length === 0 || !body.fields.every((f) => typeof f === 'string' && SF_FIELD.test(f))) {
      return c.json({ error: 'invalid_fields', detail: 'a non-empty array of valid field names is required' }, 422);
    }
    if (deps.collectionsRepo !== undefined) {
      const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
      if (collection === undefined) return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
    }
    const enc = deps.vault.encrypt(
      serializeSalesforceConfig({ refreshToken: body.refresh_token, instanceUrl: body.instance_url, object: body.object, fields: body.fields as string[] }),
    );
    const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
      collection_id: body.collection_id,
      provider_id: 'salesforce',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });
    return c.json(presentConnection(conn), 201);
  });

  // ROADMAP-v4 M2: GitHub connect. The api-key axis (like S3) — a static PAT/token + a
  // repo list stored as an encrypted `{token, repos}` config blob. Token never echoed.
  app.post('/v1/connectors/github/connect', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    if (deps.vault === undefined) {
      return c.json(
        { error: 'connector_vault_unconfigured', detail: 'CONNECTOR_VAULT_KEY is not configured' },
        503,
      );
    }
    const body = await readJsonBody<ConnectBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    if (typeof body.token !== 'string' || body.token === '') {
      return c.json({ error: 'invalid_token', detail: 'a GitHub PAT/token is required' }, 422);
    }
    if (!Array.isArray(body.repos) || body.repos.length === 0 || !body.repos.every((r) => typeof r === 'string' && r !== '')) {
      return c.json({ error: 'invalid_repos', detail: 'a non-empty repos array (["owner/repo"]) is required' }, 422);
    }
    if (deps.collectionsRepo !== undefined) {
      const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
      if (collection === undefined) {
        return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
      }
    }
    const enc = deps.vault.encrypt(serializeGithubConfig({ token: body.token, repos: body.repos as string[] }));
    const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
      collection_id: body.collection_id,
      provider_id: 'github',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });
    return c.json(presentConnection(conn), 201);
  });

  // M13: Notion connect. Notion has NO refresh_token — the OAuth exchange yields a
  // long-lived access token. We store it with a far-future expiry so the shared
  // OAuthTokenService never attempts a (nonexistent) refresh, proving the token
  // service generalizes across refresh / no-refresh providers unchanged.
  app.post('/v1/connectors/notion/connect', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    if (deps.vault === undefined) {
      return c.json(
        { error: 'connector_vault_unconfigured', detail: 'CONNECTOR_VAULT_KEY is not configured' },
        503,
      );
    }
    const body = await readJsonBody<ConnectBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    if (typeof body.token !== 'string' || body.token === '') {
      return c.json({ error: 'invalid_token', detail: 'a Notion access token is required' }, 422);
    }
    if (deps.collectionsRepo !== undefined) {
      const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
      if (collection === undefined) {
        return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
      }
    }
    const cred: OAuthCredential = { accessToken: body.token, refreshToken: '', expiresAt: NO_REFRESH_EXPIRY };
    const enc = deps.vault.encrypt(JSON.stringify(cred));
    const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
      collection_id: body.collection_id,
      provider_id: 'notion',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });
    return c.json(presentConnection(conn), 201);
  });

  // M14: Microsoft 365 connect (SharePoint + OneDrive). Like Google Drive, the
  // OAuth flow yields a long-lived refresh_token (Entra `offline_access`); we
  // store it with an expired access token so the FIRST sync refreshes. The token
  // is encrypted BEFORE persistence and never echoed back (Unbreakable Rule 8).
  app.post('/v1/connectors/microsoft-365/connect', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    if (deps.vault === undefined) {
      return c.json(
        { error: 'connector_vault_unconfigured', detail: 'CONNECTOR_VAULT_KEY is not configured' },
        503,
      );
    }
    const body = await readJsonBody<ConnectBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    if (typeof body.refresh_token !== 'string' || body.refresh_token === '') {
      return c.json(
        { error: 'invalid_refresh_token', detail: 'a Microsoft OAuth refresh_token is required' },
        422,
      );
    }
    if (deps.collectionsRepo !== undefined) {
      const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
      if (collection === undefined) {
        return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
      }
    }
    const cred: OAuthCredential = { accessToken: '', refreshToken: body.refresh_token, expiresAt: 0 };
    const enc = deps.vault.encrypt(JSON.stringify(cred));
    const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
      collection_id: body.collection_id,
      provider_id: 'microsoft-365',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });
    return c.json(presentConnection(conn), 201);
  });

  // M15: Amazon S3 connect (NON-OAuth / static IAM credentials). Unlike the OAuth
  // routes there is no token to refresh — the connection stores the encrypted static
  // access-key/secret + bucket config; the sync skips the OAuthTokenService (ADR-1).
  // Secrets are encrypted BEFORE persistence and never echoed (Unbreakable Rule 8).
  app.post('/v1/connectors/s3/connect', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    if (deps.vault === undefined) {
      return c.json(
        { error: 'connector_vault_unconfigured', detail: 'CONNECTOR_VAULT_KEY is not configured' },
        503,
      );
    }
    const body = await readJsonBody<ConnectBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    // Required static-credential + bucket fields (fail-fast at the boundary).
    for (const [field, value] of [
      ['access_key_id', body.access_key_id],
      ['secret_access_key', body.secret_access_key],
      ['region', body.region],
      ['bucket', body.bucket],
    ] as const) {
      if (typeof value !== 'string' || value === '') {
        return c.json({ error: 'invalid_s3_config', detail: `${field} is required` }, 422);
      }
    }
    if (deps.collectionsRepo !== undefined) {
      const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
      if (collection === undefined) {
        return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
      }
    }
    // The credential blob carries the static creds + non-secret bucket config
    // (encrypted at rest → no schema migration for bucket/region/prefix). Built via
    // the shared `serializeS3Config` so the write path and `parseS3Config` (read
    // path) cannot drift on the credential-blob contract (DRY). The fields validated
    // above are strings; the connect body's `unknown` types are narrowed there.
    const enc = deps.vault.encrypt(
      serializeS3Config({
        accessKeyId: body.access_key_id as string,
        secretAccessKey: body.secret_access_key as string,
        region: body.region as string,
        bucket: body.bucket as string,
        ...(typeof body.prefix === 'string' && body.prefix !== '' ? { prefix: body.prefix } : {}),
        ...(typeof body.session_token === 'string' && body.session_token !== '' ? { sessionToken: body.session_token } : {}),
      }),
    );
    const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
      collection_id: body.collection_id,
      provider_id: 's3',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });
    return c.json(presentConnection(conn), 201);
  });

  // M16: Web-crawler connect (NO credential / no OAuth). Stores only the crawl config
  // (seed URL + bounds) as PLAINTEXT in the connection blob with empty iv/tag — the
  // vault is OPTIONAL for a no-credential source. The seed URL is SSRF-validated at the
  // boundary (a private/loopback/metadata host is rejected 422) so a tenant cannot
  // register a connection that would crawl internal infrastructure.
  app.post('/v1/connectors/web/connect', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    const body = await readJsonBody<ConnectBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    if (typeof body.seed_url !== 'string' || body.seed_url === '') {
      return c.json({ error: 'invalid_seed_url', detail: 'a seed_url is required' }, 422);
    }
    // Best-effort SSRF pre-check at the boundary: reject an OBVIOUSLY unsafe seed early
    // (a literal private/loopback/metadata IP or a non-http(s) scheme → 422). A DNS
    // RESOLUTION failure here does NOT block creation — the AUTHORITATIVE guard runs at
    // crawl time (assertPublicUrl on every fetch + every redirect hop, IP-pinned via
    // undici), so a seed that fails to resolve now is still guarded when it is crawled.
    try {
      await assertPublicUrl(body.seed_url);
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        return c.json({ error: 'invalid_seed_url', detail: 'seed_url is not a permitted public http(s) URL' }, 422);
      }
      // a transient/unresolvable DNS error is not a definitive block — proceed; the
      // crawl-time guard is authoritative. (Never a 500 for a connect-time DNS blip.)
    }
    const maxDepth = clampInt(body.max_depth, WEB_DEFAULT_DEPTH, 1, WEB_MAX_DEPTH_CAP);
    const maxPages = clampInt(body.max_pages, WEB_DEFAULT_PAGES, 1, WEB_MAX_PAGES_CAP);
    if (deps.collectionsRepo !== undefined) {
      const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
      if (collection === undefined) {
        return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
      }
    }
    // Store the crawl config PLAINTEXT (non-secret) with empty iv/tag → the sync reads
    // it without the vault (M16 ADR-1). No `deps.vault` access here.
    const config = JSON.stringify({ seedUrl: body.seed_url, maxDepth, maxPages });
    const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
      collection_id: body.collection_id,
      provider_id: 'web',
      encrypted_credentials: config,
      credentials_iv: '',
      credentials_tag: '',
    });
    return c.json(presentConnection(conn), 201);
  });

  // M17: Slack connect. Slack bot tokens (`xoxb-…`) are LONG-LIVED with no refresh —
  // identical to Notion. Store the token with a far-future expiry so the shared
  // OAuthTokenService never attempts a (nonexistent) refresh (M13 pattern reused).
  app.post('/v1/connectors/slack/connect', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    if (deps.vault === undefined) {
      return c.json(
        { error: 'connector_vault_unconfigured', detail: 'CONNECTOR_VAULT_KEY is not configured' },
        503,
      );
    }
    const body = await readJsonBody<ConnectBody>(c);
    if (typeof body.collection_id !== 'string' || body.collection_id === '') {
      return c.json({ error: 'invalid_collection_id' }, 422);
    }
    if (typeof body.bot_token !== 'string' || body.bot_token === '') {
      return c.json({ error: 'invalid_bot_token', detail: 'a Slack bot token is required' }, 422);
    }
    if (deps.collectionsRepo !== undefined) {
      const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
      if (collection === undefined) {
        return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
      }
    }
    const cred: OAuthCredential = { accessToken: body.bot_token, refreshToken: '', expiresAt: NO_REFRESH_EXPIRY };
    const enc = deps.vault.encrypt(JSON.stringify(cred));
    const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
      collection_id: body.collection_id,
      provider_id: 'slack',
      encrypted_credentials: enc.ciphertext,
      credentials_iv: enc.iv,
      credentials_tag: enc.tag,
    });
    return c.json(presentConnection(conn), 201);
  });

  // M18: the two Atlassian provider_ids (`confluence` + `jira`) share ONE OAuth app and
  // the SAME refresh-axis connect body — an Atlassian rotating refresh_token, stored exactly
  // like the Microsoft-365 route ({accessToken:'', refreshToken, expiresAt:0} → first sync
  // refreshes). Both routes are byte-identical bar the provider_id, so they are registered
  // by a loop (no duplicated block).
  for (const providerId of ['confluence', 'jira'] as const) {
    app.post(`/v1/connectors/${providerId}/connect`, requireScopeOnPrincipal('rag:write'), async (c: Context) => {
      if (deps.vault === undefined) {
        return c.json(
          { error: 'connector_vault_unconfigured', detail: 'CONNECTOR_VAULT_KEY is not configured' },
          503,
        );
      }
      const body = await readJsonBody<ConnectBody>(c);
      if (typeof body.collection_id !== 'string' || body.collection_id === '') {
        return c.json({ error: 'invalid_collection_id' }, 422);
      }
      if (typeof body.refresh_token !== 'string' || body.refresh_token === '') {
        return c.json({ error: 'invalid_refresh_token', detail: 'an Atlassian OAuth refresh_token is required' }, 422);
      }
      if (deps.collectionsRepo !== undefined) {
        const collection = await deps.collectionsRepo.get(getPrincipal(c).workspaceId, body.collection_id);
        if (collection === undefined) {
          return c.json({ error: 'collection_not_found', id: body.collection_id }, 404);
        }
      }
      const cred: OAuthCredential = { accessToken: '', refreshToken: body.refresh_token, expiresAt: 0 };
      const enc = deps.vault.encrypt(JSON.stringify(cred));
      const conn = await deps.connectionsRepo.create(getPrincipal(c).workspaceId, {
        collection_id: body.collection_id,
        provider_id: providerId,
        encrypted_credentials: enc.ciphertext,
        credentials_iv: enc.iv,
        credentials_tag: enc.tag,
      });
      return c.json(presentConnection(conn), 201);
    });
  }

  app.post('/v1/connectors/:id/sync', requireScopeOnPrincipal('rag:write'), async (c: Context) => {
    if (deps.queue === undefined) {
      return c.json({ error: 'queue_unavailable', detail: 'connector sync requires a configured queue' }, 503);
    }
    const id = c.req.param('id') ?? '';
    const conn = await deps.connectionsRepo.get(getPrincipal(c).workspaceId, id);
    if (conn === undefined) return c.json({ error: 'connection_not_found', id }, 404);
    const onlyFailed = c.req.query('only_failed') ?? 'false';
    if (onlyFailed !== 'true' && onlyFailed !== 'false') {
      return c.json({ error: 'invalid_only_failed', detail: 'only_failed is true or false' }, 422);
    }
    // v9-M3 T0.1: explicit SendOptions — never inherit pg-boss's defaults
    // (retryLimit: 2, retryDelay: 0 = three executions with zero spacing).
    await deps.queue.send(
      JOB_NAMES.CONNECTOR_SYNC,
      {
        connection_id: id,
        workspace_id: getPrincipal(c).workspaceId,
        ...(onlyFailed === 'true' ? { only_failed: true } : {}),
      },
      CONNECTOR_SYNC_SEND_OPTIONS,
    );
    return c.json({ status: 'enqueued', connection_id: id }, 202);
  });
}
