/**
 * R4.1 cross-cutting / r4-api-auth-baseline T2.1 — contract tests for bearer auth.
 *
 * Plan: knowledge-base/plans/r4-api-auth-baseline-plan.md v1.0
 * Goal: ≥ 10 assertions covering all 6 sub-goals.
 */
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { BearerAuthVerifier } from '../../src/server/auth/bearer-verifier.js';

const TEST_KEY = 'test-api-key-abc123';

describe('Bearer auth middleware (r4-api-auth-baseline)', () => {
  describe('with authVerifier injected (auth enabled)', () => {
    const app = createApp({ authVerifier: new BearerAuthVerifier(TEST_KEY) });

    it('sub-goal 1: missing Authorization header → 401 + WWW-Authenticate: Bearer', async () => {
      const res = await app.request('/v1/collections');
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
      const body = (await res.json()) as { error: string };
      expect(body.error).toBe('unauthorized');
    });

    it('sub-goal 1: wrong token → 401', async () => {
      const res = await app.request('/v1/collections', {
        headers: { authorization: 'Bearer wrong-key' },
      });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
    });

    it('sub-goal 2: valid token → 200 (pass-through to handler)', async () => {
      const res = await app.request('/v1/collections', {
        headers: { authorization: `Bearer ${TEST_KEY}` },
      });
      expect(res.status).toBe(200);
    });

    it('sub-goal 2: case-insensitive Bearer scheme (RFC 6750)', async () => {
      const res = await app.request('/v1/collections', {
        headers: { authorization: `bearer ${TEST_KEY}` },
      });
      expect(res.status).toBe(200);
    });

    it('sub-goal 1: non-Bearer scheme → 401', async () => {
      const res = await app.request('/v1/collections', {
        headers: { authorization: `Basic ${TEST_KEY}` },
      });
      expect(res.status).toBe(401);
    });

    it('sub-goal 5: /healthz is auth-exempt', async () => {
      const res = await app.request('/v1/healthz');
      expect(res.status).toBe(200);
    });

    it('sub-goal 1: POST /v1/webhook_endpoints without auth → 401', async () => {
      const res = await app.request('/v1/webhook_endpoints', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'e', url: 'https://r.test' }),
      });
      expect(res.status).toBe(401);
    });

    it('sub-goal 2: GET /v1/chunks/:id with valid auth → 404 (auth passes, chunk not found)', async () => {
      const res = await app.request('/v1/chunks/chk_nonexist', {
        headers: { authorization: `Bearer ${TEST_KEY}` },
      });
      expect(res.status).toBe(404); // auth passed; handler returned 404
    });
  });

  describe('with fail-closed verifier (empty key)', () => {
    const app = createApp({ authVerifier: new BearerAuthVerifier('') });

    it('sub-goal 4: empty env → fail-closed → every request 401', async () => {
      const res = await app.request('/v1/collections', {
        headers: { authorization: 'Bearer anything' },
      });
      expect(res.status).toBe(401);
    });

    it('sub-goal 4: fail-closed + no header → 401', async () => {
      const res = await app.request('/v1/collections');
      expect(res.status).toBe(401);
    });

    it('sub-goal 5: /healthz still exempt under fail-closed', async () => {
      const res = await app.request('/v1/healthz');
      expect(res.status).toBe(200);
    });
  });

  describe('without authVerifier (auth disabled — dev mode)', () => {
    const app = createApp({});

    it('sub-goal 3: no verifier + no env → all requests pass through', async () => {
      const res = await app.request('/v1/collections');
      expect(res.status).toBe(200);
    });
  });
});
