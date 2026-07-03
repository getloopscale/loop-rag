/**
 * M12 connector-foundation (T2.2, review MED-2) — Google token refresher tests.
 * Mocks google-auth-library's OAuth2Client to prove the invalid_grant → revoked
 * mapping + the empty-access-token → error mapping (the real error taxonomy).
 */
import { describe, expect, it, vi } from 'vitest';

const refreshAccessToken = vi.fn();
const setCredentials = vi.fn();

vi.mock('google-auth-library', () => ({
  OAuth2Client: class {
    setCredentials = setCredentials;
    refreshAccessToken = refreshAccessToken;
  },
}));

// imported AFTER the mock is registered
const { createGoogleTokenRefresher } = await import('./google-token-refresher.js');
const { OAuthRevokedError } = await import('./oauth-token-service.js');

const refresher = createGoogleTokenRefresher({ clientId: 'cid', clientSecret: 'sec' });

describe('google-token-refresher (M12 MED-2)', () => {
  it('maps a successful refresh to accessToken + expiresAt', async () => {
    refreshAccessToken.mockResolvedValueOnce({
      credentials: { access_token: 'fresh', expiry_date: 1_000_000_000_000, refresh_token: 'rot' },
    });
    const out = await refresher.refresh('rt');
    expect(out.accessToken).toBe('fresh');
    expect(out.expiresAt).toBe(1_000_000_000_000);
    expect(out.refreshToken).toBe('rot');
  });

  it('maps invalid_grant to a typed OAuthRevokedError with status revoked', async () => {
    refreshAccessToken.mockRejectedValueOnce(new Error('invalid_grant: Token has been expired or revoked.'));
    await expect(refresher.refresh('rt')).rejects.toMatchObject({
      name: 'OAuthRevokedError',
      nextStatus: 'revoked',
    });
  });

  it('maps a missing access_token to a typed error (never a silent empty token)', async () => {
    refreshAccessToken.mockResolvedValueOnce({ credentials: { access_token: null } });
    await expect(refresher.refresh('rt')).rejects.toBeInstanceOf(OAuthRevokedError);
  });
});
