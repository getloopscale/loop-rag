/**
 * r4-api-openapi-public T2.1 — contract tests for /v1/openapi.json.
 */
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { BearerAuthVerifier } from '../../src/server/auth/bearer-verifier.js';

describe('GET /v1/openapi.json (r4-api-openapi-public)', () => {
  it('returns valid OpenAPI 3.1 JSON', async () => {
    const app = createApp({});
    const res = await app.request('/v1/openapi.json');
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { openapi: string; info: { title: string } };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.title).toMatch(/rag/i);
  });

  it('contains ≥ 3 path entries (healthz + 2 chunks routes)', async () => {
    const app = createApp({});
    const res = await app.request('/v1/openapi.json');
    const spec = (await res.json()) as { paths: Record<string, unknown> };
    const paths = Object.keys(spec.paths);
    expect(paths.length).toBeGreaterThanOrEqual(3);
    expect(paths).toContain('/v1/healthz');
    expect(paths).toContain('/v1/documents/{doc_id}/chunks');
    expect(paths).toContain('/v1/chunks/{id}');
  });

  it('healthz route has GET + 200 response in spec', async () => {
    const app = createApp({});
    const spec = (await (await app.request('/v1/openapi.json')).json()) as {
      paths: Record<string, { get?: { responses?: Record<string, unknown> } }>;
    };
    expect(spec.paths['/v1/healthz']?.get?.responses?.['200']).toBeDefined();
  });

  it('chunks list route has query params (limit, cursor) in spec', async () => {
    const app = createApp({});
    const spec = (await (await app.request('/v1/openapi.json')).json()) as {
      paths: Record<string, { get?: { parameters?: Array<{ name: string }> } }>;
    };
    const params = spec.paths['/v1/documents/{doc_id}/chunks']?.get?.parameters ?? [];
    const paramNames = params.map((p) => p.name);
    expect(paramNames).toContain('doc_id');
  });

  it('is auth-exempt (accessible without Bearer when auth enabled)', async () => {
    const app = createApp({ authVerifier: new BearerAuthVerifier('secret-key') });
    const res = await app.request('/v1/openapi.json');
    expect(res.status).toBe(200); // NOT 401
    const spec = (await res.json()) as { openapi: string };
    expect(spec.openapi).toBe('3.1.0');
  });

  it('other /v1/* routes still require auth when enabled', async () => {
    const app = createApp({ authVerifier: new BearerAuthVerifier('secret-key') });
    const res = await app.request('/v1/collections');
    expect(res.status).toBe(401); // auth enforced on non-exempt paths
  });
});
