/**
 * M14 — the Microsoft-Entra-backed `TokenRefresher`.
 *
 * Raw `fetch` to the Entra v2.0 token endpoint (blueprint ADR-1 / Rule 9 rung 2:
 * a form-POST refresh grant is a platform primitive; MSAL rejected for a single
 * grant). Isolated behind the `TokenRefresher` port so the token service stays
 * hermetic-testable. A revoked/expired refresh_token (`invalid_grant`) maps to a
 * typed `OAuthRevokedError` (Unbreakable Rule 8). Microsoft ROTATES the
 * refresh_token on every refresh — the new one is always surfaced to persist.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/microsoft365-connector-blueprint.md § 2
 */
import { OAuthRevokedError, type TokenRefresher } from './oauth-token-service.js';

/** Injected fetch for hermetic tests (defaults to the platform `fetch`). */
export type MicrosoftTokenFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const DEFAULT_TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const SCOPE = 'offline_access Files.Read.All Sites.Read.All';

export interface Microsoft365TokenRefresherDeps {
  readonly clientId: string;
  readonly clientSecret: string;
  /** Override for a single-tenant token URL; defaults to the `common` endpoint. */
  readonly tokenUrl?: string;
  readonly fetchImpl?: MicrosoftTokenFetch;
  /** Injected clock for deterministic tests. */
  readonly now?: () => number;
}

export function createMicrosoft365TokenRefresher(deps: Microsoft365TokenRefresherDeps): TokenRefresher {
  const doFetch: MicrosoftTokenFetch = deps.fetchImpl ?? (globalThis.fetch as unknown as MicrosoftTokenFetch);
  const tokenUrl = deps.tokenUrl ?? DEFAULT_TOKEN_URL;
  const now = deps.now ?? ((): number => Date.now());

  return {
    async refresh(refreshToken: string): Promise<{ accessToken: string; expiresAt: number; refreshToken?: string }> {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: deps.clientId,
        client_secret: deps.clientSecret,
        scope: SCOPE,
        refresh_token: refreshToken,
      }).toString();

      const res = await doFetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const data = (await res.json()) as {
        access_token?: string;
        expires_in?: number;
        refresh_token?: string;
        error?: string;
        error_description?: string;
      };

      if (!res.ok) {
        // `invalid_grant` ⇒ the refresh_token is revoked or expired → fail-closed.
        if (data.error === 'invalid_grant') {
          throw new OAuthRevokedError(
            `Microsoft refresh_token revoked or expired (invalid_grant): ${data.error_description ?? ''}`,
            'revoked',
          );
        }
        throw new OAuthRevokedError(
          `Microsoft token refresh failed (${res.status}): ${data.error ?? ''} ${data.error_description ?? ''}`,
          'error',
        );
      }

      if (data.access_token === undefined || data.access_token === '') {
        // EC-6: a 200 with no access_token is a malformed/error response — fail loud, typed.
        throw new OAuthRevokedError('Microsoft returned no access_token on refresh', 'error');
      }

      // expires_in is SECONDS; default to a conservative 55-min window if absent.
      const expiresAt = data.expires_in !== undefined ? now() + data.expires_in * 1000 : now() + 55 * 60 * 1000;
      return {
        accessToken: data.access_token,
        expiresAt,
        // Microsoft rotates the refresh_token — persist the new one when present.
        ...(data.refresh_token !== undefined && data.refresh_token !== ''
          ? { refreshToken: data.refresh_token }
          : {}),
      };
    },
  };
}
