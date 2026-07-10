/**
 * ROADMAP-v4 M4 (T1.3) — the Box-backed `TokenRefresher`.
 *
 * Box OAuth2 refresh is `POST /oauth2/token` (grant_type=refresh_token) returning a NEW
 * access_token AND a NEW refresh_token (ROTATION) — the shared OAuth token service persists
 * the rotated credential (M12 path). No SDK (ADR-2), stdlib `fetch` (injectable). An
 * `invalid_grant` ⇒ the refresh_token is revoked → typed `OAuthRevokedError`.
 */
import { OAuthRevokedError, type TokenRefresher } from './oauth-token-service.js';

const TOKEN_URL = 'https://api.box.com/oauth2/token';

export interface BoxTokenRefresherDeps {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly fetchImpl?: typeof fetch;
}

export function createBoxTokenRefresher(deps: BoxTokenRefresherDeps): TokenRefresher {
  const doFetch = deps.fetchImpl ?? fetch;
  return {
    async refresh(refreshToken: string): Promise<{ accessToken: string; expiresAt: number; refreshToken?: string }> {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: deps.clientId,
        client_secret: deps.clientSecret,
      });
      const res = await doFetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
      const text = await res.text();
      if (!res.ok) {
        if (text.includes('invalid_grant')) throw new OAuthRevokedError(`Box refresh_token revoked (invalid_grant): ${text}`, 'revoked');
        throw new OAuthRevokedError(`Box token refresh failed (${res.status}): ${text}`, 'error');
      }
      const parsed = JSON.parse(text) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (parsed.access_token == null || parsed.access_token === '') {
        throw new OAuthRevokedError('Box returned no access_token on refresh', 'error');
      }
      return {
        accessToken: parsed.access_token,
        expiresAt: Date.now() + (parsed.expires_in ?? 3600) * 1000,
        // Box ROTATES the refresh_token — surface it so the shared service persists it.
        ...(parsed.refresh_token != null && parsed.refresh_token !== '' ? { refreshToken: parsed.refresh_token } : {}),
      };
    },
  };
}
