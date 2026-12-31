/**
 * M12 connector-foundation (T2.1) — the domain `Connector` port (DIP).
 *
 * The domain declares WHAT a connector does (enumerate sources, fetch content,
 * report its provider); an infrastructure adapter (e.g. `GoogleDriveConnector`)
 * implements it holding the concrete provider SDK. NO provider SDK is imported
 * here — that is the DIP boundary (`rules/architecture.md`).
 *
 * Grounded in the blueprint: all three references (Nango `BaseProvider`,
 * Composio `Toolkits`, Superglue `System`) separate a DECLARATIVE provider
 * descriptor from the CODE that talks to the API.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/connector-foundation-blueprint.md Q5
 */

/** Who wrote an item, when, and where it is. Each source fills what it knows (#544). */
export interface SourceOrigin {
  /** Where a person opens it. */
  readonly url?: string | undefined;
  /** The folder, channel, space or repository that has it. */
  readonly path?: string | undefined;
  readonly author?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly modifiedAt?: string | undefined;
  /** What the source says of it, such as `Done`. */
  readonly state?: string | undefined;
}

/** A reference to one source object in the provider (a Google Drive file). */
export interface SourceRef {
  /** The provider's stable id for this source — becomes the document `external_id`. */
  readonly externalId: string;
  readonly name: string;
  readonly mimeType: string;
  /** RFC3339 modified timestamp, when the provider supplies one. */
  readonly modifiedTime?: string;
  readonly origin?: SourceOrigin;
  /** Changes with the content. An item that comes with the same one is not read again. */
  readonly version?: string;
  /** The listing already found out that it cannot be read. */
  readonly error?: Error;
  /** True when the source was removed at the origin (drives a document delete). */
  readonly removed?: boolean;
}

/** The fetched content of one source. */
export interface SourceContent {
  readonly text: string;
  readonly mimeType: string;
  /** What only the content tells. It wins over the origin of the listing. */
  readonly origin?: SourceOrigin;
  /** #104 — set true by a binary connector when the source is an image-only / scanned
   * PDF (extracted text ≪ page count); threaded to the document's `metadata.ocr_gap`.
   * Optional + additive: HTML-text connectors and non-PDF sources omit it. */
  readonly ocr_gap?: boolean;
  /** Where each page of a PDF starts in `text`, and its number. */
  readonly page_starts?: readonly (readonly [offset: number, page: number | null])[];
}

/** Who can read an item at its source, in the names that `document_readers` has. */
export interface ItemReaders {
  /** `user:ana@example.com`, `domain:example.com` or `anyone`, in lower case. Empty is nobody. */
  readonly readers: readonly string[];
  /** The list may miss somebody: it was shared with a group, or the source does not show who reads it. */
  readonly unknown?: 'groups' | 'not_shown';
}

/** The result of a discover pass — the sources plus the next incremental cursor. */
export interface DiscoverResult {
  readonly sources: AsyncIterable<SourceRef>;
  /** The cursor to persist for the next incremental sync (provider page token). */
  readonly nextCursor: string;
  /**
   * Whether `sources` had every item of the source, so that what is missing was removed there. It is asked
   * after `sources` ends. Absent means no.
   */
  readonly isComplete?: () => boolean;
}

/**
 * The domain connector port. An adapter enumerates sources (`discover` — full
 * on first sync, incremental when a cursor is supplied), fetches one source's
 * content (`fetch`), and reports its `providerId`.
 */
export interface Connector {
  readonly providerId: string;
  /** An incremental `discover` tells what was removed. Without it, the whole source is listed now and then. */
  readonly reportsRemovals?: boolean;
  discover(cursor?: string): Promise<DiscoverResult>;
  fetch(ref: SourceRef): Promise<SourceContent>;
  /** Who can read each item now, by external id. Without it, a connection cannot be `readable_by` = `source`. */
  listReaders?(): Promise<ReadonlyMap<string, ItemReaders>>;
}

/** OAuth authorize parameters for a provider (declarative, Nango providers.yaml analogue). */
export interface OAuthAuthorizeParams {
  readonly responseType: 'code';
  /** MUST be 'offline' for Google to return a refresh_token. */
  readonly accessType: 'offline' | 'online';
  /** 'consent' forces re-consent so a refresh_token is (re)issued. */
  readonly prompt?: 'consent' | 'select_account' | 'none';
}

/**
 * Declarative provider descriptor — auth mode + endpoints + scopes + base URL.
 * `authMode` spans the two auth axes: `oauth2` (google-drive / notion /
 * microsoft-365) and `api-key` (M15 — s3, static IAM credentials; the OAuth
 * endpoint/scope fields are empty for these providers).
 */
export interface ProviderDescriptor {
  readonly providerId: string;
  readonly displayName: string;
  readonly authMode: 'oauth2' | 'api-key' | 'none';
  readonly authorizationUrl: string;
  readonly tokenUrl: string;
  readonly authorizeParams: OAuthAuthorizeParams;
  readonly defaultScopes: readonly string[];
  readonly apiBaseUrl: string;
}

/**
 * Google Drive provider descriptor. `access_type=offline` + `prompt=consent`
 * are load-bearing (EC-4): without them Google issues no refresh_token and the
 * connection cannot survive the ~1h access-token lifetime — every re-sync would
 * fail. Grounded in `references/nango/packages/providers/providers.yaml:8860`.
 */
export const googleDriveDescriptor: ProviderDescriptor = {
  providerId: 'google-drive',
  displayName: 'Google Drive',
  authMode: 'oauth2',
  authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  authorizeParams: {
    responseType: 'code',
    accessType: 'offline',
    prompt: 'consent',
  },
  defaultScopes: ['https://www.googleapis.com/auth/drive.readonly'],
  apiBaseUrl: 'https://www.googleapis.com',
};

/**
 * M13 — Notion provider descriptor. Unlike Google Drive, Notion issues a
 * LONG-LIVED access token with NO refresh (the `notion:` provider in Nango has
 * no `refresh_params`) — so `accessType: 'online'` and the connection stores
 * the token with a far-future expiry so the OAuth token service never refreshes
 * it (the M12 service is reused unchanged). Grounded in
 * `references/nango/packages/providers/providers.yaml:13872`.
 */
export const notionDescriptor: ProviderDescriptor = {
  providerId: 'notion',
  displayName: 'Notion',
  authMode: 'oauth2',
  authorizationUrl: 'https://api.notion.com/v1/oauth/authorize',
  tokenUrl: 'https://api.notion.com/v1/oauth/token',
  authorizeParams: {
    responseType: 'code',
    accessType: 'online',
  },
  defaultScopes: [],
  apiBaseUrl: 'https://api.notion.com',
};

/**
 * M14 — Microsoft 365 (SharePoint + OneDrive via MS Graph) provider descriptor.
 * Same OAuth2-refresh axis as Google Drive: the `offline_access` scope issues a
 * (rotating) refresh_token so the connection survives the ~1h access-token
 * lifetime. `Files.Read.All` + `Sites.Read.All` cover OneDrive + SharePoint
 * document libraries. Endpoints are the Microsoft Entra v2.0 common endpoints.
 * Grounded in the discovery blueprint (Entra token doc + Graph delta/drive docs).
 */
export const microsoft365Descriptor: ProviderDescriptor = {
  providerId: 'microsoft-365',
  displayName: 'Microsoft 365',
  authMode: 'oauth2',
  authorizationUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
  tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
  authorizeParams: {
    responseType: 'code',
    // Microsoft issues a refresh_token via the `offline_access` SCOPE (below),
    // not a URL param — `accessType:'offline'` is kept for descriptor uniformity.
    accessType: 'offline',
  },
  defaultScopes: ['offline_access', 'Files.Read.All', 'Sites.Read.All'],
  apiBaseUrl: 'https://graph.microsoft.com',
};

/**
 * M15 — Amazon S3 provider descriptor. The NON-OAuth (api-key) auth axis: the
 * connection stores static IAM access-key/secret credentials in the vault, so
 * there is NO OAuth authorize/token flow (the endpoint + scope fields are empty).
 * This proves the `Connector` framework generalizes off the OAuth axis — the
 * `OAuthTokenService` / `TokenRefresher` step is skipped for `api-key` providers.
 */
export const s3Descriptor: ProviderDescriptor = {
  providerId: 's3',
  displayName: 'Amazon S3',
  authMode: 'api-key',
  authorizationUrl: '',
  tokenUrl: '',
  authorizeParams: { responseType: 'code', accessType: 'online' },
  defaultScopes: [],
  apiBaseUrl: 'https://s3.amazonaws.com',
};

/**
 * M16 — Web-crawler provider descriptor. The NO-AUTH (`none`) axis: a `web`
 * connection stores only crawl config (seed URL + bounds) — NO OAuth flow AND NO
 * stored credential (the vault is optional). This proves the `Connector` framework
 * generalizes off the credential axis entirely — the sync skips BOTH the token
 * service AND credential decryption for `authMode:'none'` providers.
 */
export const webDescriptor: ProviderDescriptor = {
  providerId: 'web',
  displayName: 'Web Crawler',
  authMode: 'none',
  authorizationUrl: '',
  tokenUrl: '',
  authorizeParams: { responseType: 'code', accessType: 'online' },
  defaultScopes: [],
  apiBaseUrl: '',
};

/**
 * M17 — Slack provider descriptor. OAuth2 with a LONG-LIVED bot token (`xoxb-…`)
 * that has NO refresh (Slack token rotation is opt-in, unused) — the same no-refresh
 * axis as Notion (`accessType:'online'`, stored with a far-future expiry so the OAuth
 * token service never refreshes). The read scopes cover public + private channel
 * history. Grounded in `references/nango/packages/providers/providers.yaml` (Slack
 * OAuth endpoints + cursor pagination + no refresh_url).
 */
export const slackDescriptor: ProviderDescriptor = {
  providerId: 'slack',
  displayName: 'Slack',
  authMode: 'oauth2',
  authorizationUrl: 'https://slack.com/oauth/v2/authorize',
  tokenUrl: 'https://slack.com/api/oauth.v2.access',
  authorizeParams: { responseType: 'code', accessType: 'online' },
  defaultScopes: ['channels:read', 'channels:history', 'groups:read', 'groups:history', 'users:read'],
  apiBaseUrl: 'https://slack.com/api',
};

/**
 * ROADMAP-v4 M0 — Dropbox provider descriptor. OAuth2-refresh axis (same as Google
 * Drive): Dropbox issues a long-lived refresh_token when the authorize request sets
 * `token_access_type=offline` (mapped to `accessType:'offline'` for descriptor
 * uniformity), so the connection survives the ~4h access-token lifetime. The read
 * scopes cover file metadata + content. Grounded in
 * `references/nango/packages/providers/providers.yaml` (Dropbox OAuth endpoints).
 */
export const dropboxDescriptor: ProviderDescriptor = {
  providerId: 'dropbox',
  displayName: 'Dropbox',
  authMode: 'oauth2',
  authorizationUrl: 'https://www.dropbox.com/oauth2/authorize',
  tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
  authorizeParams: { responseType: 'code', accessType: 'offline' },
  defaultScopes: ['files.metadata.read', 'files.content.read'],
  apiBaseUrl: 'https://api.dropboxapi.com',
};

/**
 * ROADMAP-v4 M1 — Gmail provider descriptor. Reuses the SAME Google OAuth app as
 * Google Drive (one app, incremental scopes — ADR-2); only the read scope differs
 * (`gmail.readonly`). OAuth2-refresh axis (`accessType:'offline'`) so the connection
 * survives the ~1h access-token lifetime. Grounded in
 * `references/nango/packages/providers/providers.yaml` (Google OAuth endpoints).
 */
export const gmailDescriptor: ProviderDescriptor = {
  providerId: 'gmail',
  displayName: 'Gmail',
  authMode: 'oauth2',
  authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  authorizeParams: { responseType: 'code', accessType: 'offline', prompt: 'consent' },
  defaultScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
  apiBaseUrl: 'https://gmail.googleapis.com',
};

/**
 * ROADMAP-v4 M2 — GitHub provider descriptor. The NON-OAuth (api-key) axis (like S3):
 * a GitHub PAT / installation token is a STATIC credential — no OAuth authorize/token
 * flow (the endpoint + scope fields are empty). The connection stores an encrypted
 * `{token, repos}` config blob; the sync skips the OAuth token service entirely.
 */
export const githubDescriptor: ProviderDescriptor = {
  providerId: 'github',
  displayName: 'GitHub',
  authMode: 'api-key',
  authorizationUrl: '',
  tokenUrl: '',
  authorizeParams: { responseType: 'code', accessType: 'online' },
  defaultScopes: [],
  apiBaseUrl: 'https://api.github.com',
};

/**
 * ROADMAP-v4 M3 — Salesforce provider descriptor. The config axis: Salesforce is
 * OAuth2-refresh, but each org's API base is a per-instance `instance_url` returned on
 * every refresh — which does not fit the shared OAuth token service's bare-access-token
 * material. So the connection stores an encrypted `{refreshToken, instanceUrl, object,
 * fields}` config blob and the Salesforce client refreshes its OWN access token (ADR-1);
 * the sync skips the shared token service (NON_OAUTH). No shared OAuth endpoints here.
 */
export const salesforceDescriptor: ProviderDescriptor = {
  providerId: 'salesforce',
  displayName: 'Salesforce',
  authMode: 'api-key',
  authorizationUrl: '',
  tokenUrl: '',
  authorizeParams: { responseType: 'code', accessType: 'online' },
  defaultScopes: [],
  apiBaseUrl: '',
};

/**
 * ROADMAP-v4 M4 — Box provider descriptor. OAuth2-refresh with a ROTATING refresh_token
 * (like Microsoft 365 / Atlassian) — the shared OAuth token service persists the rotated
 * credential on each refresh. Box has a FIXED API base (`api.box.com`), so unlike Salesforce
 * it fits the shared token service cleanly. Grounded in
 * `references/nango/packages/providers/providers.yaml` (Box OAuth endpoints).
 */
export const boxDescriptor: ProviderDescriptor = {
  providerId: 'box',
  displayName: 'Box',
  authMode: 'oauth2',
  authorizationUrl: 'https://account.box.com/api/oauth2/authorize',
  tokenUrl: 'https://api.box.com/oauth2/token',
  authorizeParams: { responseType: 'code', accessType: 'offline' },
  defaultScopes: [],
  apiBaseUrl: 'https://api.box.com',
};

/**
 * ROADMAP-v4 M5 — Zendesk provider descriptor. The NON-OAuth (api-key) axis (like S3/GitHub):
 * a Zendesk API token is a STATIC credential (Basic auth `{email}/token:{apiToken}`) — no OAuth
 * flow. The connection stores an encrypted `{subdomain, email, apiToken}` config blob; the sync
 * skips the OAuth token service. The per-account base is `{subdomain}.zendesk.com`.
 */
export const zendeskDescriptor: ProviderDescriptor = {
  providerId: 'zendesk',
  displayName: 'Zendesk',
  authMode: 'api-key',
  authorizationUrl: '',
  tokenUrl: '',
  authorizeParams: { responseType: 'code', accessType: 'online' },
  defaultScopes: [],
  apiBaseUrl: '',
};

/**
 * M18 — Atlassian provider descriptor (shared by the `confluence` + `jira`
 * provider_ids under ONE Atlassian OAuth 2.0 (3LO) app). The ROTATING-REFRESH axis
 * (same as Microsoft 365): Atlassian issues a refresh_token via the `offline_access`
 * scope and rotates it on every refresh — `accessType:'offline'` for descriptor
 * uniformity. Cloud REST is addressed per-site at `apiBaseUrl/ex/{jira|confluence}/
 * {cloudId}/…` (cloudId resolved lazily from `/oauth/token/accessible-resources`).
 * The read scopes cover Confluence content + Jira work. Grounded in
 * `references/nango/packages/providers/providers.yaml` (:1798-1817) + `providers.scopes.yaml`.
 */
export const atlassianDescriptor: ProviderDescriptor = {
  providerId: 'atlassian',
  displayName: 'Atlassian (Confluence + Jira)',
  authMode: 'oauth2',
  authorizationUrl: 'https://auth.atlassian.com/authorize',
  tokenUrl: 'https://auth.atlassian.com/oauth/token',
  // Atlassian issues + rotates a refresh_token via the `offline_access` SCOPE (below);
  // authorize also needs `audience=api.atlassian.com` + `prompt=consent` at the edge.
  authorizeParams: { responseType: 'code', accessType: 'offline' },
  defaultScopes: [
    'offline_access',
    'read:confluence-content.all',
    'read:confluence-space.summary',
    'read:jira-work',
    'read:jira-user',
  ],
  apiBaseUrl: 'https://api.atlassian.com',
};
