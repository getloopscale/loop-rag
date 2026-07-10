/**
 * ROADMAP-v4 M0 (T1.3) — Dropbox token refresher tests (hermetic: injected fetch).
 */
import { describe, expect, it, vi } from 'vitest';

import { createDropboxTokenRefresher } from './dropbox-token-refresher.js';
import { OAuthRevokedError } from './oauth-token-service.js';

describe('dropbox-token-refresher (M0 T1.3)', () => {
  it('test_refresh_returns_access_token_and_expiry', async () => {
    const before = Date.now();
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ access_token: 'at', expires_in: 14400, token_type: 'bearer' }), { status: 200 }),
    ) as unknown as typeof fetch;
    const refresher = createDropboxTokenRefresher({ clientId: 'cid', clientSecret: 'sec', fetchImpl });
    const out = await refresher.refresh('rt');
    expect(out.accessToken).toBe('at');
    expect(out.expiresAt).toBeGreaterThan(before + 14000 * 1000); // ~4h in the future
  });

  it('test_refresh_invalid_grant_raises_OAuthRevokedError', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'refresh token revoked' }), { status: 400 }),
    ) as unknown as typeof fetch;
    const refresher = createDropboxTokenRefresher({ clientId: 'cid', clientSecret: 'sec', fetchImpl });
    await expect(refresher.refresh('rt')).rejects.toBeInstanceOf(OAuthRevokedError);
    await expect(refresher.refresh('rt')).rejects.toMatchObject({ nextStatus: 'revoked' });
  });
});
