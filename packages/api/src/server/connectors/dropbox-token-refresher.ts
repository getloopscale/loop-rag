/**
 * ROADMAP-v4 M0 (T1.3) — the Dropbox-backed `TokenRefresher`.
 *
 * Dropbox OAuth2 refresh is a plain `POST /oauth2/token` (grant_type=refresh_token) —
 * no SDK needed (ADR-1), stdlib `fetch` (injectable for hermetic tests). Dropbox
 * refresh_tokens are long-lived and do NOT rotate, so no `refreshToken` is returned.
 * An `invalid_grant` response ⇒ the refresh_token is revoked → typed `OAuthRevokedError`.
 */
import { OAuthRevokedError, type TokenRefresher } from './oauth-token-service.js';

const TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token';

export interface DropboxTokenRefresherDeps {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly fetchImpl?: typeof fetch;
}

export function createDropboxTokenRefresher(deps: DropboxTokenRefresherDeps): TokenRefresher {
  const doFetch = deps.fetchImpl ?? fetch;
  return {
    async refresh(refreshToken: string): Promise<{ accessToken: string; expiresAt: number; refreshToken?: string }> {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: deps.clientId,
        client_secret: deps.clientSecret,
      });
      const res = await doFetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const text = await res.text();
      if (!res.ok) {
        // `invalid_grant` ⇒ the refresh_token is revoked/expired → fail-closed.
        if (text.includes('invalid_grant')) {
          throw new OAuthRevokedError(`Dropbox refresh_token revoked (invalid_grant): ${text}`, 'revoked');
        }
        throw new OAuthRevokedError(`Dropbox token refresh failed (${res.status}): ${text}`, 'error');
      }
      const parsed = JSON.parse(text) as { access_token?: string; expires_in?: number };
      if (parsed.access_token == null || parsed.access_token === '') {
        throw new OAuthRevokedError('Dropbox returned no access_token on refresh', 'error');
      }
      return {
        accessToken: parsed.access_token,
        expiresAt: Date.now() + (parsed.expires_in ?? 14400) * 1000,
      };
    },
  };
}
