/**
 * OAuth 2.1 resource-server configuration for the streamable-HTTP transport
 * (LoopScale MCP contract, getloopscale/loop-runtime#477 step 6).
 *
 * The MCP server is a resource server: every token it accepts is issued by the
 * platform authorization server (Ory Hydra), signed RS256 and bound to THIS
 * server's canonical URI as audience. Nothing here has a default that could make
 * a misconfigured deployment accept tokens meant for someone else — the resource
 * and the issuer are required, and the process refuses to start without them.
 */

/** The subset of `process.env` the loader reads. */
export type OAuthEnv = Readonly<Record<string, string | undefined>>;

export interface OAuthResourceConfig {
  /** The canonical URI of this MCP server; the audience every token must carry. */
  readonly resource: string;
  /** Matched byte-for-byte against the token `iss`. */
  readonly issuer: string;
  readonly jwksUri: string;
  /** Advertised in the protected-resource metadata; may be empty. */
  readonly scopesSupported: readonly string[];
  /** Scopes every token must carry, else 403 insufficient_scope; may be empty. */
  readonly requiredScopes: readonly string[];
  /** Plain HTTP off localhost is allowed because a gateway or mesh terminates TLS in front. */
  readonly tlsTerminatedUpstream: boolean;
}

/** Raised when the OAuth configuration is absent or malformed. Never echoes a secret. */
export class OAuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OAuthConfigError';
  }
}

const WELL_KNOWN = '/.well-known/oauth-protected-resource';

function required(env: OAuthEnv, name: string): string {
  const value = env[name]?.trim();
  if (value === undefined || value === '') {
    throw new OAuthConfigError(`Missing required environment variable: ${name}`);
  }
  return value;
}

function absoluteUrl(name: string, value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OAuthConfigError(`${name} must be an absolute http(s) URL, got '${value}'`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new OAuthConfigError(`${name} must be an absolute http(s) URL, got '${value}'`);
  }
  return url;
}

function list(raw: string | undefined): readonly string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Reads the resource-server configuration from the environment:
 * `LOOPMCP_RESOURCE`, `LOOPSCALE_OAUTH_ISSUER` (both required), `LOOPSCALE_OAUTH_JWKS_URI`
 * (default `<issuer>.well-known/jwks.json`), `LOOPMCP_SCOPES_SUPPORTED`,
 * `LOOPMCP_REQUIRED_SCOPES` and `LOOPMCP_TLS_TERMINATED_UPSTREAM`.
 */
export function loadOAuthConfig(env: OAuthEnv): OAuthResourceConfig {
  const resource = required(env, 'LOOPMCP_RESOURCE');
  const resourceUrl = absoluteUrl('LOOPMCP_RESOURCE', resource);
  if (resource.endsWith('/')) {
    throw new OAuthConfigError(`LOOPMCP_RESOURCE must not end with a trailing slash, got '${resource}'`);
  }
  if (resourceUrl.search !== '' || resourceUrl.hash !== '') {
    throw new OAuthConfigError('LOOPMCP_RESOURCE must not carry a query or a fragment');
  }

  const issuer = required(env, 'LOOPSCALE_OAUTH_ISSUER');
  absoluteUrl('LOOPSCALE_OAUTH_ISSUER', issuer);

  const explicitJwks = env['LOOPSCALE_OAUTH_JWKS_URI']?.trim();
  const jwksUri =
    explicitJwks !== undefined && explicitJwks !== ''
      ? explicitJwks
      : `${issuer.endsWith('/') ? issuer : `${issuer}/`}.well-known/jwks.json`;
  absoluteUrl('LOOPSCALE_OAUTH_JWKS_URI', jwksUri);

  return {
    resource,
    issuer,
    jwksUri,
    scopesSupported: list(env['LOOPMCP_SCOPES_SUPPORTED']),
    requiredScopes: list(env['LOOPMCP_REQUIRED_SCOPES']),
    tlsTerminatedUpstream: env['LOOPMCP_TLS_TERMINATED_UPSTREAM']?.trim().toLowerCase() === 'true',
  };
}

function resourcePath(resource: string): string {
  const path = new URL(resource).pathname;
  return path === '/' ? '' : path;
}

/** The unauthenticated metadata locations: the root form and, for a resource with a path, the suffixed form. */
export function resourceMetadataPaths(resource: string): readonly string[] {
  const path = resourcePath(resource);
  return path === '' ? [WELL_KNOWN] : [WELL_KNOWN, `${WELL_KNOWN}${path}`];
}

/** The metadata URL a 401/403 challenge points clients at (RFC 9728 § 5.1). */
export function resourceMetadataUrl(resource: string): string {
  return `${new URL(resource).origin}${WELL_KNOWN}${resourcePath(resource)}`;
}

/** The RFC 9728 protected-resource metadata document. */
export function protectedResourceMetadata(cfg: OAuthResourceConfig): Record<string, unknown> {
  return {
    resource: cfg.resource,
    authorization_servers: [cfg.issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: [...cfg.scopesSupported],
  };
}
