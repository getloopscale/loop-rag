/**
 * M18 (T1.3) — resolveCloudId unit tests. Edge (valid accessible-resources) + negative
 * (empty array, non-2xx → typed error).
 */
import { describe, expect, it, vi } from 'vitest';

import { AtlassianNoResourceError, resolveCloudId } from './atlassian-cloudid.js';
import { AtlassianApiError, type AtlassianFetch } from './atlassian-error.js';

function fakeFetch(status: number, body: unknown): AtlassianFetch {
  return vi.fn(async () => ({ status, headers: { get: () => null }, json: async () => body }));
}

describe('resolveCloudId', () => {
  it('resolves the first accessible resource to {cloudId, baseUrl}', async () => {
    const doFetch = fakeFetch(200, [
      { id: 'cid-123', url: 'https://acme.atlassian.net', name: 'Acme' },
      { id: 'cid-other', url: 'https://other.atlassian.net' },
    ]);
    const site = await resolveCloudId(doFetch, 'access-tok');
    expect(site).toEqual({ cloudId: 'cid-123', baseUrl: 'https://acme.atlassian.net' });
  });

  it('sends the access token as a Bearer header', async () => {
    const doFetch = fakeFetch(200, [{ id: 'c', url: 'https://x.atlassian.net' }]);
    await resolveCloudId(doFetch, 'the-token');
    const call = (doFetch as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(call[1].headers['Authorization']).toBe('Bearer the-token');
    expect(call[0]).toContain('accessible-resources');
  });

  // NEGATIVE — an empty accessible-resources array (a 2xx granting no site) → AtlassianNoResourceError.
  it('throws AtlassianNoResourceError on an empty resource list', async () => {
    await expect(resolveCloudId(fakeFetch(200, []), 'tok')).rejects.toBeInstanceOf(AtlassianNoResourceError);
  });

  // NEGATIVE — a non-2xx joins the shared typed taxonomy so it classifies correctly downstream.
  it('maps a 401 at accessible-resources to a FATAL AtlassianApiError (fail-closed, not untyped)', async () => {
    await expect(resolveCloudId(fakeFetch(401, {}), 'tok')).rejects.toMatchObject({ name: 'AtlassianApiError', fatal: true, retryable: false });
  });

  it('maps a 429 at accessible-resources to a RETRYABLE AtlassianApiError (bounded retry, not untyped)', async () => {
    const err = await resolveCloudId(fakeFetch(429, {}), 'tok').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AtlassianApiError);
    expect((err as AtlassianApiError).retryable).toBe(true);
  });
});
