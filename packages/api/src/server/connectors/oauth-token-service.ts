/**
 * M12 connector-foundation (T2.2) — OAuth token service.
 *
 * Resolves a fresh access token for a connection, refreshing BEFORE expiry
 * (5-minute margin, per `references/superglue/packages/core/utils/oauth-token-refresh.ts:19`).
 * The concrete Google refresh lives behind the `TokenRefresher` port (DIP) so
 * the service is hermetic-testable with an injected fake — no live Google.
 *
 * Typed errors (Unbreakable Rule 8): a revoked/expired refresh_token surfaces
 * as `OAuthRevokedError` and the connection status flips (never an infinite
 * retry, never a swallowed failure).
 *
 * @see .claude/knowledge-base/discoveries/blueprints/connector-foundation-blueprint.md Q6
 * @see references/nango/packages/shared/lib/clients/oauth2.client.ts:84 (getFreshOAuth2Credentials)
 */

/** The decrypted OAuth credential stored (encrypted) on a connection. */
export interface OAuthCredential {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** Access-token expiry, epoch milliseconds. */
  readonly expiresAt: number;
}

/** Connection status transitions the token service may drive. */
export type ConnectionStatus = 'active' | 'expired' | 'revoked' | 'error' | 'syncing';

/** Raised when the refresh_token itself is revoked or expired — fail-closed. */
export class OAuthRevokedError extends Error {
  readonly nextStatus: ConnectionStatus;
  constructor(message: string, nextStatus: ConnectionStatus) {
    super(message);
    this.name = 'OAuthRevokedError';
    this.nextStatus = nextStatus;
  }
}

/** Port that exchanges a refresh_token for a fresh access token (Google impl backs it). */
export interface TokenRefresher {
  /**
   * @throws OAuthRevokedError when the refresh_token is `invalid_grant` (revoked)
   *   or expired — the caller flips the connection status accordingly.
   */
  refresh(refreshToken: string): Promise<{
    accessToken: string;
    expiresAt: number;
    /** Google may rotate the refresh_token; when present, persist the new one. */
    refreshToken?: string;
  }>;
}

/** Result of resolving an access token; `updated` present ⇒ persist the new credential. */
export interface ResolvedToken {
  readonly accessToken: string;
  readonly updated?: OAuthCredential;
}

/** Refresh when the access token is within this many ms of expiry. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export interface OAuthTokenServiceDeps {
  readonly refresher: TokenRefresher;
  /** Injected clock for deterministic tests. */
  readonly now?: () => number;
}

export interface OAuthTokenService {
  /**
   * Return a valid access token for the credential, refreshing before expiry.
   * When a refresh happened, `updated` carries the new credential to persist.
   * @throws OAuthRevokedError when the refresh_token is revoked/expired.
   */
  resolveAccessToken(cred: OAuthCredential): Promise<ResolvedToken>;
}

export function createOAuthTokenService(deps: OAuthTokenServiceDeps): OAuthTokenService {
  const now = deps.now ?? ((): number => Date.now());

  return {
    async resolveAccessToken(cred: OAuthCredential): Promise<ResolvedToken> {
      const isFresh = cred.expiresAt - now() > REFRESH_MARGIN_MS;
      if (isFresh) {
        return { accessToken: cred.accessToken };
      }
      // Within the margin (or already expired) → refresh. OAuthRevokedError
      // propagates to the caller, which flips the connection status.
      const refreshed = await deps.refresher.refresh(cred.refreshToken);
      const updated: OAuthCredential = {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? cred.refreshToken,
        expiresAt: refreshed.expiresAt,
      };
      return { accessToken: updated.accessToken, updated };
    },
  };
}
