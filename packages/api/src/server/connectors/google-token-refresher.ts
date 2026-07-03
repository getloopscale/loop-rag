/**
 * M12 connector-foundation (T2.2) — the Google-backed `TokenRefresher`.
 *
 * Wraps `google-auth-library`'s `OAuth2Client` (Rule 9 — the official client
 * knows Google's refresh semantics). Isolated behind the `TokenRefresher` port
 * so the token service stays hermetic-testable with a fake. A revoked/expired
 * refresh_token (`invalid_grant`) is mapped to a typed `OAuthRevokedError`.
 */
import { OAuth2Client } from 'google-auth-library';

import { OAuthRevokedError, type TokenRefresher } from './oauth-token-service.js';

export interface GoogleTokenRefresherDeps {
  readonly clientId: string;
  readonly clientSecret: string;
}

export function createGoogleTokenRefresher(deps: GoogleTokenRefresherDeps): TokenRefresher {
  return {
    async refresh(refreshToken: string): Promise<{
      accessToken: string;
      expiresAt: number;
      refreshToken?: string;
    }> {
      const client = new OAuth2Client({
        clientId: deps.clientId,
        clientSecret: deps.clientSecret,
      });
      client.setCredentials({ refresh_token: refreshToken });
      try {
        const { credentials } = await client.refreshAccessToken();
        if (credentials.access_token == null || credentials.access_token === '') {
          throw new OAuthRevokedError('Google returned no access_token on refresh', 'error');
        }
        return {
          accessToken: credentials.access_token,
          // expiry_date is epoch ms; default to a conservative 55-min window if absent.
          expiresAt: credentials.expiry_date ?? Date.now() + 55 * 60 * 1000,
          ...(credentials.refresh_token != null && credentials.refresh_token !== ''
            ? { refreshToken: credentials.refresh_token }
            : {}),
        };
      } catch (err) {
        if (err instanceof OAuthRevokedError) throw err;
        const message = (err as Error).message ?? '';
        // `invalid_grant` ⇒ the refresh_token is revoked or expired → fail-closed.
        if (message.includes('invalid_grant')) {
          throw new OAuthRevokedError(
            `Google refresh_token revoked or expired (invalid_grant): ${message}`,
            'revoked',
          );
        }
        // Any other failure is a transient/error condition — surface typed, not swallowed.
        throw new OAuthRevokedError(`Google token refresh failed: ${message}`, 'error');
      }
    },
  };
}
