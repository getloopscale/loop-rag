/**
 * Contract test (plan r4-sdk-typescript T4.1, ADR D1 drift guard).
 *
 * Boots the API in-process, fetches the live `GET /v1/openapi.json`, and asserts
 * every non-exempt spec path+method is covered by an SDK route-manifest entry —
 * and that no manifest entry is stale (absent from the spec). This is what makes
 * the hand-written SDK (D1) safe: CI fails the moment the API and SDK diverge.
 */
import { describe, expect, it } from 'vitest';

import { createApp } from 'looprag-api/app';
import { CreateCollectionParamsSchema, UpdateCollectionParamsSchema } from 'looprag-contract';

import { EXEMPT_PATHS, ROUTES } from '../../src/routes.js';

interface SpecDoc {
  readonly paths: Record<string, Record<string, unknown>>;
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);

function routeKey(method: string, path: string): string {
  return `${method.toLowerCase()} ${path}`;
}

async function loadSpec(): Promise<SpecDoc> {
  const app = createApp({});
  const res = await app.request('/v1/openapi.json');
  expect(res.status).toBe(200);
  return (await res.json()) as SpecDoc;
}

/** Spec [method, path] pairs minus auth-exempt infra routes. */
function specRoutes(spec: SpecDoc): string[] {
  const out: string[] = [];
  for (const [path, ops] of Object.entries(spec.paths)) {
    if (EXEMPT_PATHS.has(path)) continue;
    for (const method of Object.keys(ops)) {
      if (HTTP_METHODS.has(method.toLowerCase())) out.push(routeKey(method, path));
    }
  }
  return out;
}

describe('SDK ⟷ OpenAPI contract (T4.1)', () => {
  it('test_sdk_covers_all_nonexempt_v1_routes', async () => {
    const spec = await loadSpec();
    const sdk = new Set(ROUTES.map((r) => routeKey(r.method, r.path)));
    const missing = specRoutes(spec).filter((r) => !sdk.has(r));
    expect(missing, `SDK missing methods for: ${missing.join(', ')}`).toEqual([]);
  });

  it('test_no_stale_manifest_entries', async () => {
    const spec = await loadSpec();
    const specSet = new Set(specRoutes(spec));
    const stale = ROUTES.map((r) => routeKey(r.method, r.path)).filter((r) => !specSet.has(r));
    expect(stale, `SDK manifest has routes absent from the spec: ${stale.join(', ')}`).toEqual([]);
  });

  it('the server accepts every field the types of create and update offer for a collection', async () => {
    const app = createApp({});
    const values: Record<string, unknown> = { name: 'docs', description: 'About us', metadata: { team: 'a' } };
    const send = (method: string, path: string, shape: object) => {
      const body = Object.fromEntries(Object.keys(shape).map((field) => [field, values[field] ?? null]));
      return app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    };
    const created = await send('POST', '/v1/collections', CreateCollectionParamsSchema.shape);
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const updated = await send('PATCH', `/v1/collections/${id}`, UpdateCollectionParamsSchema.shape);
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject(values);
  });
});
