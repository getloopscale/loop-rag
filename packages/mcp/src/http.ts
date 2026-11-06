/**
 * `@usetheo/rag-mcp/http` — the streamable-HTTP resource-server surface, for a host
 * that can supply a tenant-scoped RagClient without forwarding the caller's token.
 *
 * The theo-rag server image is that host (`packages/api/src/mcp.ts`): it validates
 * the access token here and runs the tools against its own in-process API, scoped
 * to the token's tenant. The standalone `theo-rag-mcp` bin has no such path, which
 * is why it serves stdio only.
 */
export { parseArgs, CliError, type CliConfig, type HttpConfig } from './cli.js';
export {
  loadOAuthConfig,
  OAuthConfigError,
  protectedResourceMetadata,
  resourceMetadataPaths,
  resourceMetadataUrl,
  type OAuthResourceConfig,
} from './auth/oauth-config.js';
export {
  createTokenVerifier,
  InvalidTokenError,
  TokenVerifierUnavailableError,
  type TokenIdentity,
  type TokenVerifier,
} from './auth/token-verifier.js';
export {
  assertTransportSecurity,
  connectStreamableHttp,
  type StreamableHttpHandle,
  type StreamableHttpOptions,
  type TenantBinding,
  type TransportLog,
} from './transports/streamable-http.js';
