/**
 * M14 — Microsoft 365 token refresher unit tests (hermetic, injected fetch).
 * Proves the Entra refresh_token exchange: rotation surfaced, invalid_grant →
 * revoked, other error → error, missing access_token → error (EC-6).
 */
import { describe, expect, it, vi } from 'vitest';

import { OAuthRevokedError } from './oauth-token-service.js';
import { createMicrosoft365TokenRefresher, type MicrosoftTokenFetch } from './microsoft365-token-refresher.js';

function fakeFetch(status: number, body: unknown): MicrosoftTokenFetch {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }));
}

const deps = { clientId: 'cid', clientSecret: 'csecret' };

describe('createMicrosoft365TokenRefresher', () => {
  it('exchanges a refresh_token for an access token + surfaces the rotated refresh_token', async () => {
    const now = 1_000_000;
    const refresher = createMicrosoft365TokenRefresher({
      ...deps,
      fetchImpl: fakeFetch(200, { access_token: 'at', expires_in: 3599, refresh_token: 'rt2' }),
      now: () => now,
    });
    const out = await refresher.refresh('rt1');
    expect(out.accessToken).toBe('at');
    expect(out.expiresAt).toBe(now + 3599 * 1000);
    expect(out.refreshToken).toBe('rt2'); // Microsoft rotates — persist the new one
  });

  it('maps invalid_grant to OAuthRevokedError(nextStatus="revoked") — fail-closed', async () => {
    const refresher = createMicrosoft365TokenRefresher({
      ...deps,
      fetchImpl: fakeFetch(400, { error: 'invalid_grant', error_description: 'AADSTS700082 token expired' }),
    });
    await expect(refresher.refresh('rt1')).rejects.toMatchObject({
      name: 'OAuthRevokedError',
      nextStatus: 'revoked',
    });
  });

  it('maps any other error to OAuthRevokedError(nextStatus="error") — transient', async () => {
    const refresher = createMicrosoft365TokenRefresher({
      ...deps,
      fetchImpl: fakeFetch(500, { error: 'server_error' }),
    });
    await expect(refresher.refresh('rt1')).rejects.toMatchObject({
      name: 'OAuthRevokedError',
      nextStatus: 'error',
    });
  });

  it('EC-6: a 200 with no access_token throws OAuthRevokedError (not a silent undefined)', async () => {
    const refresher = createMicrosoft365TokenRefresher({
      ...deps,
      fetchImpl: fakeFetch(200, { expires_in: 3599 }),
    });
    await expect(refresher.refresh('rt1')).rejects.toBeInstanceOf(OAuthRevokedError);
  });

  it('a 200 with an access_token but NO expires_in falls back to a conservative 55-min expiry', async () => {
    const now = 2_000_000;
    const refresher = createMicrosoft365TokenRefresher({
      ...deps,
      fetchImpl: fakeFetch(200, { access_token: 'at' }), // no expires_in
      now: () => now,
    });
    const out = await refresher.refresh('rt1');
    expect(out.accessToken).toBe('at');
    expect(out.expiresAt).toBe(now + 55 * 60 * 1000);
    expect(out.refreshToken).toBeUndefined(); // none rotated
  });
});
