/**
 * r4-api-rate-limiting T2.1 — contract tests for rate-limit middleware.
 *
 * Uses `rateLimitRpm: 3` via createApp option (NOT env var — avoids
 * polluting other test files in the same vitest process).
 */
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';

const LOW_RPM = 3;

describe('Rate-limit middleware (r4-api-rate-limiting)', () => {
  function makeApp() {
    return createApp({ rateLimitRpm: LOW_RPM });
  }

  it('sub-goal 1: under-limit requests pass through (200)', async () => {
    const app = makeApp();
    const res = await app.request('/v1/collections');
    expect(res.status).toBe(200);
  });

  it('sub-goal 2: over-limit requests get 429 + Retry-After', async () => {
    const app = makeApp();
    for (let i = 0; i < LOW_RPM; i++) await app.request('/v1/collections');
    const res = await app.request('/v1/collections');
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('rate_limit_exceeded');
    expect(res.headers.get('retry-after')).toBeDefined();
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });

  it('sub-goal 3: /v1/healthz bypasses rate-limit', async () => {
    const app = makeApp();
    for (let i = 0; i < LOW_RPM + 1; i++) await app.request('/v1/collections');
    const res = await app.request('/v1/healthz');
    expect(res.status).toBe(200);
  });

  it('sub-goal 3: /v1/openapi.json bypasses rate-limit', async () => {
    const app = makeApp();
    for (let i = 0; i < LOW_RPM + 1; i++) await app.request('/v1/collections');
    const res = await app.request('/v1/openapi.json');
    expect(res.status).toBe(200);
  });

  it('sub-goal 4: per-key isolation (different auth keys have independent counters)', async () => {
    const app = makeApp();
    for (let i = 0; i < LOW_RPM; i++) {
      await app.request('/v1/collections', {
        headers: { authorization: 'Bearer key-a' },
      });
    }
    // key-a exhausted; key-b should NOT be rate-limited
    const res = await app.request('/v1/collections', {
      headers: { authorization: 'Bearer key-b' },
    });
    expect(res.status).not.toBe(429);
  });

  it('reaching the limit of model calls leaves the reads open, and the other way round', async () => {
    const post = (app: ReturnType<typeof makeApp>, path: string) =>
      app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

    const asked = makeApp();
    for (const path of ['/v1/answers', '/v1/answers/stream', '/v1/retrievals']) {
      expect((await post(asked, path)).status).not.toBe(429);
    }
    expect((await post(asked, '/v1/answers')).status).toBe(429);
    expect((await asked.request('/v1/collections')).status).toBe(200);

    const browsed = makeApp();
    for (let i = 0; i < LOW_RPM; i++) await browsed.request('/v1/collections');
    expect((await browsed.request('/v1/collections')).status).toBe(429);
    expect((await post(browsed, '/v1/answers')).status).not.toBe(429);
  });

  it('a team that opens fifteen screens in a minute is not refused by default', async () => {
    const app = createApp({});
    const seen = new Set<number>();
    for (let i = 0; i < 15 * 8; i++) seen.add((await app.request('/v1/collections')).status);
    expect([...seen]).toEqual([200]);
  });

  it('sub-goal 5: the default limit allows many requests without hitting limit', async () => {
    const defaultApp = createApp({}); // from the env or the built in default
    // 10 requests never reach it
    for (let i = 0; i < 10; i++) {
      const res = await defaultApp.request('/v1/collections');
      expect(res.status).toBe(200);
    }
  });
});
