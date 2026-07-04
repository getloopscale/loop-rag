/**
 * M18 (T2.1) — the Atlassian-3LO-backed `TokenRefresher`.
 *
 * Raw `fetch` to `https://auth.atlassian.com/oauth/token` (blueprint ADR-2 / Rule 9:
 * a refresh grant is a platform primitive; an Atlassian SDK is net-negative). Cloned
 * from `microsoft365-token-refresher.ts` — same `TokenRefresher` port, same
 * `invalid_grant → OAuthRevokedError` mapping (Unbreakable Rule 8), same rotation
 * discipline. Two differences from the MS refresher: (1) Atlassian's token endpoint
 * takes a JSON body (not form-urlencoded); (2) no `scope` on refresh (scopes are bound
 * at authorize time). Atlassian ROTATES the refresh_token on every refresh — the new
 * one is always surfaced to persist, else the next sync fails with `invalid_grant`.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/atlassian-connector-blueprint.md § 5 (ADR-2)
 */
import { OAuthRevokedError, type TokenRefresher } from './oauth-token-service.js';

/** Injected fetch for hermetic tests (defaults to the platform `fetch`). */
export type AtlassianTokenFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const DEFAULT_TOKEN_URL = 'https://auth.atlassian.com/oauth/token';

export interface AtlassianTokenRefresherDeps {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly tokenUrl?: string;
  readonly fetchImpl?: AtlassianTokenFetch;
  /** Injected clock for deterministic tests. */
  readonly now?: () => number;
}

export function createAtlassianTokenRefresher(deps: AtlassianTokenRefresherDeps): TokenRefresher {
  const doFetch: AtlassianTokenFetch = deps.fetchImpl ?? globalThis.fetch;
  const tokenUrl = deps.tokenUrl ?? DEFAULT_TOKEN_URL;
  const now = deps.now ?? ((): number => Date.now());

  return {
    async refresh(refreshToken: string): Promise<{ accessToken: string; expiresAt: number; refreshToken?: string }> {
      // Atlassian's /oauth/token accepts a JSON body (unlike Entra's form-urlencoded).
      const body = JSON.stringify({
        grant_type: 'refresh_token',
        client_id: deps.clientId,
        client_secret: deps.clientSecret,
        refresh_token: refreshToken,
      });

      const res = await doFetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      // Guard the parse: a non-JSON body (e.g. an HTML 5xx from an upstream proxy) must
      // become a typed OAuthRevokedError, never a raw SyntaxError.
      let data: {
        access_token?: string;
        expires_in?: number;
        refresh_token?: string;
        error?: string;
        error_description?: string;
      };
      try {
        data = (await res.json()) as typeof data;
      } catch {
        throw new OAuthRevokedError(`Atlassian token refresh returned a non-JSON body (${res.status})`, 'error');
      }

      if (!res.ok) {
        // `invalid_grant` ⇒ the (rotated/spent/revoked) refresh_token is dead → fail-closed.
        if (data.error === 'invalid_grant') {
          throw new OAuthRevokedError(
            `Atlassian refresh_token revoked or expired (invalid_grant): ${data.error_description ?? ''}`,
            'revoked',
          );
        }
        throw new OAuthRevokedError(
          `Atlassian token refresh failed (${res.status}): ${data.error ?? ''} ${data.error_description ?? ''}`,
          'error',
        );
      }

      if (data.access_token === undefined || data.access_token === '') {
        // A 200 with no access_token is a malformed/error response — fail loud, typed.
        throw new OAuthRevokedError('Atlassian returned no access_token on refresh', 'error');
      }

      // expires_in is SECONDS; default to a conservative 55-min window if absent.
      const expiresAt = data.expires_in !== undefined ? now() + data.expires_in * 1000 : now() + 55 * 60 * 1000;
      return {
        accessToken: data.access_token,
        expiresAt,
        // Atlassian ROTATES the refresh_token — persist the new one when present.
        ...(data.refresh_token !== undefined && data.refresh_token !== ''
          ? { refreshToken: data.refresh_token }
          : {}),
      };
    },
  };
}
