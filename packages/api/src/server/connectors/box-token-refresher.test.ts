/** ROADMAP-v4 M4 (T1.3) — Box token refresher tests (hermetic: injected fetch). */
import { describe, expect, it, vi } from 'vitest';
import { createBoxTokenRefresher } from './box-token-refresher.js';
import { OAuthRevokedError } from './oauth-token-service.js';

describe('box-token-refresher (M4 T1.3)', () => {
  it('test_refresh_returns_rotated_refresh_token', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ access_token: 'at2', refresh_token: 'rt2', expires_in: 3600 }), { status: 200 })) as unknown as typeof fetch;
    const out = await createBoxTokenRefresher({ clientId: 'c', clientSecret: 's', fetchImpl }).refresh('rt1');
    expect(out.accessToken).toBe('at2');
    expect(out.refreshToken).toBe('rt2'); // rotation surfaced for persistence
  });
  it('test_refresh_invalid_grant_raises_OAuthRevokedError', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })) as unknown as typeof fetch;
    const r = createBoxTokenRefresher({ clientId: 'c', clientSecret: 's', fetchImpl });
    await expect(r.refresh('rt1')).rejects.toBeInstanceOf(OAuthRevokedError);
    await expect(r.refresh('rt1')).rejects.toMatchObject({ nextStatus: 'revoked' });
  });
});
