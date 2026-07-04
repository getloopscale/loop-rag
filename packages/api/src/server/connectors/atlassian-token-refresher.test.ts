/**
 * M18 (T2.1) — Atlassian token refresher unit tests (hermetic, injected fetch).
 * Proves the 3LO refresh_token exchange: rotation surfaced (edge), invalid_grant →
 * revoked, other error → error, missing access_token → error (negative), JSON body.
 */
import { describe, expect, it, vi } from 'vitest';

import { createAtlassianTokenRefresher, type AtlassianTokenFetch } from './atlassian-token-refresher.js';
import { OAuthRevokedError } from './oauth-token-service.js';

function fakeFetch(status: number, body: unknown): AtlassianTokenFetch {
  return vi.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body }));
}

const deps = { clientId: 'cid', clientSecret: 'csecret' };

describe('createAtlassianTokenRefresher', () => {
  it('exchanges a refresh_token for an access token + surfaces the ROTATED refresh_token', async () => {
    const now = 1_000_000;
    const refresher = createAtlassianTokenRefresher({
      ...deps,
      fetchImpl: fakeFetch(200, { access_token: 'at', expires_in: 3600, refresh_token: 'rotated-rt' }),
      now: () => now,
    });
    const out = await refresher.refresh('spent-rt');
    expect(out.accessToken).toBe('at');
    expect(out.expiresAt).toBe(now + 3600 * 1000);
    expect(out.refreshToken).toBe('rotated-rt'); // Atlassian rotates — persist the new one
  });

  it('posts a JSON body with grant_type=refresh_token to the Atlassian token endpoint', async () => {
    const fetchImpl = fakeFetch(200, { access_token: 'at', expires_in: 3600 });
    const refresher = createAtlassianTokenRefresher({ ...deps, fetchImpl });
    await refresher.refresh('rt');
    const call = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { headers: Record<string, string>; body: string }];
    expect(call[0]).toBe('https://auth.atlassian.com/oauth/token');
    expect(call[1].headers['Content-Type']).toBe('application/json');
    const parsed = JSON.parse(call[1].body) as { grant_type: string; refresh_token: string };
    expect(parsed.grant_type).toBe('refresh_token');
    expect(parsed.refresh_token).toBe('rt');
  });

  // NEGATIVE — a spent/rotated/revoked refresh_token → invalid_grant → fail-closed.
  it('maps invalid_grant to OAuthRevokedError(nextStatus="revoked")', async () => {
    const refresher = createAtlassianTokenRefresher({
      ...deps,
      fetchImpl: fakeFetch(403, { error: 'invalid_grant', error_description: 'refresh token is invalid' }),
    });
    await expect(refresher.refresh('rt')).rejects.toMatchObject({ name: 'OAuthRevokedError', nextStatus: 'revoked' });
  });

  it('maps any other error to OAuthRevokedError(nextStatus="error")', async () => {
    const refresher = createAtlassianTokenRefresher({ ...deps, fetchImpl: fakeFetch(500, { error: 'server_error' }) });
    await expect(refresher.refresh('rt')).rejects.toMatchObject({ name: 'OAuthRevokedError', nextStatus: 'error' });
  });

  // NEGATIVE — a 200 with no access_token is malformed → typed error, not a silent undefined.
  it('a 200 with no access_token throws OAuthRevokedError', async () => {
    const refresher = createAtlassianTokenRefresher({ ...deps, fetchImpl: fakeFetch(200, { expires_in: 3600 }) });
    await expect(refresher.refresh('rt')).rejects.toBeInstanceOf(OAuthRevokedError);
  });

  it('falls back to a conservative 55-min expiry when expires_in is absent', async () => {
    const now = 2_000_000;
    const refresher = createAtlassianTokenRefresher({ ...deps, fetchImpl: fakeFetch(200, { access_token: 'at' }), now: () => now });
    const out = await refresher.refresh('rt');
    expect(out.expiresAt).toBe(now + 55 * 60 * 1000);
    expect(out.refreshToken).toBeUndefined();
  });
});
