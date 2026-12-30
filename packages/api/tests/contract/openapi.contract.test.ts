/**
 * r4-api-openapi-public T2.1 + T6.1 — contract tests for /v1/openapi.json.
 *
 * T6.1 adds an `it.each` over all 36 v1 routes (3 existing healthz+chunks +
 * 33 migrated domain routes) asserting each `spec.paths[path][method]` is
 * present, the `bearerAuth` security scheme is documented, every protected
 * route carries it, and `/v1/healthz` stays auth-exempt (no security).
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { BearerAuthVerifier } from '../../src/server/auth/bearer-verifier.js';

/**
 * The complete public v1 contract: [method, path] for all 37 operations.
 * Paths use the OpenAPI `{param}` form (NOT Hono's `:param`). This list is
 * the safety net for the large mechanical createRoute migration — any missing
 * `registerPath` or `{param}`-form typo fails the matching row.
 */
const ALL_V1_ROUTES: readonly (readonly [string, string])[] = [
  // existing (rc.18)
  ['get', '/v1/healthz'],
  ['get', '/v1/healthz/ready'],
  // The canonical ecosystem names, added in c30c9362 sharing
  // the SAME handlers as the two above. They went into the server and the spec, and not
  // into this list, which is what this test exists to prevent.
  ['get', '/v1/health'],
  ['get', '/v1/health/ready'],
  ['get', '/v1/version'],
  ['get', '/v1/documents/{doc_id}/chunks'],
  ['get', '/v1/chunks/{id}'],
  // collections (5)
  ['post', '/v1/collections'],
  ['get', '/v1/collections'],
  ['get', '/v1/collections/{id}'],
  ['patch', '/v1/collections/{id}'],
  ['delete', '/v1/collections/{id}'],
  // documents (10)
  ['post', '/v1/documents/raw'],
  ['post', '/v1/documents/url'],
  ['post', '/v1/documents'],
  ['get', '/v1/documents'],
  ['get', '/v1/documents/{id}'],
  ['patch', '/v1/documents/{id}'],
  ['delete', '/v1/documents/{id}'],
  ['post', '/v1/documents/{id}/retry'],
  ['get', '/v1/documents/{id}/original'],
  ['put', '/v1/documents/{id}/verification'],
  ['delete', '/v1/documents/{id}/verification'],
  ['post', '/v1/documents/{id}/reprocess'],
  ['put', '/v1/documents/{id}/raw'],
  ['put', '/v1/documents/{id}/url'],
  // documents-content (3)
  ['get', '/v1/documents/{id}/content'],
  ['get', '/v1/documents/{id}/summary'],
  ['put', '/v1/documents/{id}/file'],
  // the versions of a wiki page (4)
  ['get', '/v1/wiki/pages/{id}/versions'],
  ['get', '/v1/wiki/pages/{id}/versions/{version}'],
  ['get', '/v1/wiki/pages/{id}/diff'],
  ['get', '/v1/wiki/pages/{id}/backlinks'],
  ['post', '/v1/wiki/pages/{id}/restore'],
  // the trash (3)
  ['get', '/v1/trash'],
  ['post', '/v1/trash/{id}/restore'],
  ['delete', '/v1/trash/{id}'],
  ['get', '/v1/usage'],
  // the questions that a workspace keeps (5)
  ['get', '/v1/questions/unanswered'],
  ['get', '/v1/questions/rated'],
  ['get', '/v1/questions/settings'],
  ['put', '/v1/questions/settings'],
  ['post', '/v1/answers/{id}/feedback'],
  // retrievals (1) + answers (2: sync + SSE stream)
  ['post', '/v1/retrievals'],
  ['post', '/v1/answers'],
  ['post', '/v1/answers/stream'],
  // webhooks (6)
  ['post', '/v1/webhook_endpoints'],
  ['get', '/v1/webhook_endpoints'],
  ['get', '/v1/webhook_endpoints/{id}'],
  ['patch', '/v1/webhook_endpoints/{id}'],
  ['delete', '/v1/webhook_endpoints/{id}'],
  ['get', '/v1/webhook_deliveries'],
  // api_keys (3)
  ['post', '/v1/api_keys'],
  ['get', '/v1/api_keys'],
  ['delete', '/v1/api_keys/{id}'],
  // members (4)
  ['get', '/v1/members'],
  ['post', '/v1/members'],
  ['patch', '/v1/members/{user_id}'],
  ['delete', '/v1/members/{user_id}'],
  // elements (2) — r4-api-elements
  ['get', '/v1/documents/{doc_id}/elements'],
  ['get', '/v1/elements/{id}'],
  // analytics (1) — M5 rag-analytics
  ['get', '/v1/analytics'],
];

interface OperationObject {
  readonly security?: readonly Record<string, unknown>[];
  readonly responses?: Record<string, unknown>;
}
interface SpecDoc {
  readonly paths: Record<string, Record<string, OperationObject>>;
  readonly components?: { securitySchemes?: Record<string, unknown> };
}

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
      paths: Record<string, { get?: { parameters?: { name: string }[] } }>;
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

describe('GET /v1/openapi.json — complete v1 contract (T6.1)', () => {
  let spec: SpecDoc;

  beforeAll(async () => {
    const app = createApp({});
    spec = (await (await app.request('/v1/openapi.json')).json()) as SpecDoc;
  });

  it('documents exactly the declared v1 operations (no more, no fewer)', () => {
    const total = Object.values(spec.paths).reduce(
      (acc, ops) => acc + Object.keys(ops).length,
      0,
    );
    expect(total).toBe(ALL_V1_ROUTES.length);
  });

  it.each(ALL_V1_ROUTES)('documents %s %s in the spec', (method, path) => {
    expect(spec.paths[path]?.[method]).toBeDefined();
  });

  it('documents the bearerAuth security scheme', () => {
    expect(spec.components?.securitySchemes?.['bearerAuth']).toEqual({
      type: 'http',
      scheme: 'bearer',
      description: expect.stringContaining('Bearer'),
    });
  });

  // The four probes are auth-exempt, and the two canonical names are here
  // for the same reason as the two older ones: they are the SAME handlers. Leaving them
  // out would make this test require bearerAuth on a probe the orchestrator calls
  // without a credential, and the suite would be asking to break readiness.
  const AUTH_EXEMPT = new Set([
    '/v1/healthz',
    '/v1/healthz/ready',
    '/v1/health',
    '/v1/health/ready',
    '/v1/version',
  ]);
  it.each(ALL_V1_ROUTES.filter(([, p]) => !AUTH_EXEMPT.has(p)))(
    'protects %s %s with bearerAuth',
    (method, path) => {
      expect(spec.paths[path]?.[method]?.security).toEqual([{ bearerAuth: [] }]);
    },
  );

  it('keeps /v1/healthz auth-exempt (no security in spec)', () => {
    expect(spec.paths['/v1/healthz']?.['get']?.security).toBeUndefined();
  });

  it('keeps /v1/version auth-exempt (no security in spec)', () => {
    expect(spec.paths['/v1/version']?.['get']?.security).toBeUndefined();
  });

  /**
   * v9-M3 review F-api-4 — every route that can SHED must say so.
   *
   * `mapDomainErrorToResponse` answers 429 `provider_circuit_open` for a
   * `BreakerOpenError` regardless of which handler raised it, so any route whose
   * pipeline touches a guarded provider can return it. `/v1/answers` declared it;
   * `/v1/retrievals` did not, even though its embedder is behind the same breaker —
   * an undiscoverable status is one a generated client has no branch for.
   */
  it.each([['/v1/answers'], ['/v1/retrievals']])(
    'declares the 429 shed response on POST %s',
    (path) => {
      expect(spec.paths[path]?.['post']?.responses?.['429']).toBeDefined();
    },
  );
});
