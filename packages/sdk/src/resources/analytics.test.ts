import { describe, expect, it } from 'vitest';

import { RagClient, type FetchLike } from '../client.js';

describe('Analytics resource (M5)', () => {
  it('test_summary_hits_analytics_route_with_since', async () => {
    let url = '';
    const fetch: FetchLike = async (u) => {
      url = u;
      return new Response(
        JSON.stringify({
          window: { since: '2026-06-16T00:00:00.000Z' },
          totals: { retrievals: 1, answers: 0, empty_retrieval_rate: 0 },
          latency: { p50_ms: 5, p95_ms: 9 },
          confidence: { high: 0, medium: 0, low: 0 },
        }),
        { status: 200 },
      );
    };
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const out = await c.analytics.summary({ since: '2026-06-16T00:00:00.000Z' });
    expect(out.totals.retrievals).toBe(1);
    expect(url).toContain('/v1/analytics');
    expect(url).toContain('since=');
  });

  it('test_summary_without_since', async () => {
    const fetch: FetchLike = async () =>
      new Response(
        JSON.stringify({
          window: { since: '' },
          totals: { retrievals: 0, answers: 0, empty_retrieval_rate: 0 },
          latency: { p50_ms: 0, p95_ms: 0 },
          confidence: { high: 0, medium: 0, low: 0 },
        }),
        { status: 200 },
      );
    const c = new RagClient({ apiKey: 'k', baseURL: 'http://h', fetch });
    const out = await c.analytics.summary();
    expect(out.latency.p50_ms).toBe(0);
  });
});
