/**
 * OAuth 2.1 resource-server configuration for the streamable-HTTP transport
 * (LoopScale MCP contract, getloopscale/loop-runtime#477 step 6).
 *
 * The MCP server is a resource server: every token it accepts is issued by the
 * configured authorization server, signed RS256 and bound to THIS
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

/** The names before 0.3.0. Read for one more release, when the present name is not set. */
const FORMER_NAMES = {
  LOOPRAG_MCP_RESOURCE: 'LOOPMCP_RESOURCE',
  LOOPRAG_MCP_OAUTH_ISSUER: 'LOOPSCALE_OAUTH_ISSUER',
  LOOPRAG_MCP_OAUTH_JWKS_URI: 'LOOPSCALE_OAUTH_JWKS_URI',
  LOOPRAG_MCP_SCOPES_SUPPORTED: 'LOOPMCP_SCOPES_SUPPORTED',
  LOOPRAG_MCP_REQUIRED_SCOPES: 'LOOPMCP_REQUIRED_SCOPES',
  LOOPRAG_MCP_TLS_TERMINATED_UPSTREAM: 'LOOPMCP_TLS_TERMINATED_UPSTREAM',
} as const;

type Setting = keyof typeof FORMER_NAMES;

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
 * `LOOPRAG_MCP_RESOURCE`, `LOOPRAG_MCP_OAUTH_ISSUER` (both required), `LOOPRAG_MCP_OAUTH_JWKS_URI`
 * (default `<issuer>.well-known/jwks.json`), `LOOPRAG_MCP_SCOPES_SUPPORTED`,
 * `LOOPRAG_MCP_REQUIRED_SCOPES` and `LOOPRAG_MCP_TLS_TERMINATED_UPSTREAM`.
 */
export function loadOAuthConfig(
  env: OAuthEnv,
  /** Called with the former name in use and the name to set instead. */
  onFormerName: (former: string, name: string) => void = () => undefined,
): OAuthResourceConfig {
  const read = (name: Setting): string | undefined => {
    const value = env[name]?.trim();
    if (value !== undefined && value !== '') return value;
    const former = env[FORMER_NAMES[name]]?.trim();
    if (former === undefined || former === '') return undefined;
    onFormerName(FORMER_NAMES[name], name);
    return former;
  };
  const required = (name: Setting): string => {
    const value = read(name);
    if (value === undefined) throw new OAuthConfigError(`Missing required environment variable: ${name}`);
    return value;
  };

  const resource = required('LOOPRAG_MCP_RESOURCE');
  const resourceUrl = absoluteUrl('LOOPRAG_MCP_RESOURCE', resource);
  if (resource.endsWith('/')) {
    throw new OAuthConfigError(`LOOPRAG_MCP_RESOURCE must not end with a trailing slash, got '${resource}'`);
  }
  if (resourceUrl.search !== '' || resourceUrl.hash !== '') {
    throw new OAuthConfigError('LOOPRAG_MCP_RESOURCE must not carry a query or a fragment');
  }

  const issuer = required('LOOPRAG_MCP_OAUTH_ISSUER');
  absoluteUrl('LOOPRAG_MCP_OAUTH_ISSUER', issuer);

  const jwksUri =
    read('LOOPRAG_MCP_OAUTH_JWKS_URI') ?? `${issuer.endsWith('/') ? issuer : `${issuer}/`}.well-known/jwks.json`;
  absoluteUrl('LOOPRAG_MCP_OAUTH_JWKS_URI', jwksUri);

  return {
    resource,
    issuer,
    jwksUri,
    scopesSupported: list(read('LOOPRAG_MCP_SCOPES_SUPPORTED')),
    requiredScopes: list(read('LOOPRAG_MCP_REQUIRED_SCOPES')),
    tlsTerminatedUpstream: read('LOOPRAG_MCP_TLS_TERMINATED_UPSTREAM')?.toLowerCase() === 'true',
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
