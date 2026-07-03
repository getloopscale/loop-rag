/**
 * M12 connector-foundation (T2.2) — OAuth token service tests (hermetic).
 * A fake TokenRefresher + an injected clock — no live Google.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createOAuthTokenService,
  OAuthRevokedError,
  type OAuthCredential,
  type TokenRefresher,
} from './oauth-token-service.js';

const T0 = 1_000_000_000_000; // fixed epoch ms

function cred(overrides: Partial<OAuthCredential> = {}): OAuthCredential {
  return { accessToken: 'access-1', refreshToken: 'refresh-1', expiresAt: T0 + 3_600_000, ...overrides };
}

describe('oauth-token-service (M12 T2.2)', () => {
  it('uses the cached token when not within 5 min of expiry', async () => {
    const refresher: TokenRefresher = { refresh: vi.fn() };
    const svc = createOAuthTokenService({ refresher, now: () => T0 });
    const res = await svc.resolveAccessToken(cred({ expiresAt: T0 + 3_600_000 }));
    expect(res.accessToken).toBe('access-1');
    expect(res.updated).toBeUndefined();
    expect(refresher.refresh).not.toHaveBeenCalled();
  });

  // M13 D1 — a Notion (no-refresh) credential is stored with a far-future expiry;
  // the token service MUST return the long-lived token WITHOUT ever calling the
  // refresher (Notion has no refresh_token). This is the reuse-across-providers proof.
  it('D1: a far-future-expiry (no-refresh / Notion) credential is returned without ever refreshing', async () => {
    const refresher: TokenRefresher = { refresh: vi.fn() };
    const svc = createOAuthTokenService({ refresher, now: () => T0 });
    const res = await svc.resolveAccessToken(
      cred({ accessToken: 'notion-long-lived', refreshToken: '', expiresAt: Number.MAX_SAFE_INTEGER }),
    );
    expect(res.accessToken).toBe('notion-long-lived');
    expect(res.updated).toBeUndefined();
    expect(refresher.refresh).not.toHaveBeenCalled();
  });

  it('refreshes when the access token is within 5 min of expiry, and returns the new credential to persist', async () => {
    const refresher: TokenRefresher = {
      refresh: vi.fn().mockResolvedValue({ accessToken: 'access-2', expiresAt: T0 + 3_600_000 }),
    };
    const svc = createOAuthTokenService({ refresher, now: () => T0 });
    // expires in 4 minutes → within the 5-min margin
    const res = await svc.resolveAccessToken(cred({ expiresAt: T0 + 4 * 60 * 1000 }));
    expect(refresher.refresh).toHaveBeenCalledOnce();
    expect(res.accessToken).toBe('access-2');
    expect(res.updated?.accessToken).toBe('access-2');
    expect(res.updated?.refreshToken).toBe('refresh-1'); // unchanged when Google doesn't rotate
  });

  it('persists a rotated refresh_token when Google returns one', async () => {
    const refresher: TokenRefresher = {
      refresh: vi.fn().mockResolvedValue({ accessToken: 'a3', expiresAt: T0 + 3_600_000, refreshToken: 'refresh-2' }),
    };
    const svc = createOAuthTokenService({ refresher, now: () => T0 });
    const res = await svc.resolveAccessToken(cred({ expiresAt: T0 - 1 })); // already expired
    expect(res.updated?.refreshToken).toBe('refresh-2');
  });

  it('propagates OAuthRevokedError when the refresh_token is revoked (fail-closed)', async () => {
    const refresher: TokenRefresher = {
      refresh: vi.fn().mockRejectedValue(new OAuthRevokedError('invalid_grant', 'revoked')),
    };
    const svc = createOAuthTokenService({ refresher, now: () => T0 });
    await expect(svc.resolveAccessToken(cred({ expiresAt: T0 - 1 }))).rejects.toBeInstanceOf(
      OAuthRevokedError,
    );
  });
});
