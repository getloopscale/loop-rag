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

  it('sub-goal 5: default RPM (60) allows many requests without hitting limit', async () => {
    const defaultApp = createApp({}); // uses default RPM from env or 60
    // 10 requests should never hit 60 RPM
    for (let i = 0; i < 10; i++) {
      const res = await defaultApp.request('/v1/collections');
      expect(res.status).toBe(200);
    }
  });
});
