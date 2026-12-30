/**
 * Integration tests — global app.onError safety net (r4-api-error-handling T1.1).
 *
 * Drives a route whose repository throws an UNHANDLED Postgres error (collections
 * POST has no local PG catch) and asserts the global handler maps the SQLSTATE to
 * the correct HTTP status. Also a regression: a non-PG error still yields 500
 * (behavior unchanged). The documents 23505→200 / 23503→404 per-handler
 * recoveries are covered by documents-pg.integration.test.ts (complement).
 *
 * Uses the in-memory app (no pool) + a throwing CollectionsRepository stub — no
 * real Postgres needed, so it runs in the contract config too; gated here under
 * integration for consistency with the suite.
 */
import { HTTPException } from 'hono/http-exception';
import { describe, expect, it } from 'vitest';

import type { Collection, CollectionsRepository } from '../../src/server/store/collections-store.js';

import { createTestApp } from './_helpers/auth.js';
import { describeIntegration } from './_helpers/env.js';

/** A CollectionsRepository whose `create` throws the given error. */
function throwingCollectionsRepo(err: unknown): CollectionsRepository {
  const reject = (): Promise<never> => Promise.reject(err);
  return {
    create: reject,
    get: () => Promise.resolve(undefined),
    list: () => Promise.resolve([] as Collection[]),
    listPage: () => Promise.resolve({ items: [], next_cursor: null }),
    count: () => Promise.resolve(0),
    update: () => Promise.resolve(undefined),
    delete: () => Promise.resolve(false),
    bumpCacheEpoch: () => Promise.resolve(),
  };
}

/** Build a real Error carrying a pg SQLSTATE `.code` (how the pg driver throws). */
function pgError(code: string): Error {
  return Object.assign(new Error(`pg ${code}`), { code });
}

/** Build a real Error whose `.cause` carries the pg code (Drizzle-wrapped). */
function drizzleWrapped(code: string): Error {
  return Object.assign(new Error('DrizzleQueryError'), { cause: pgError(code) });
}

async function postCollection(err: unknown): Promise<Response> {
  const app = createTestApp({ collectionsRepository: throwingCollectionsRepo(err) });
  return app.request('/v1/collections', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'x' }),
  });
}

describeIntegration('error handling — global app.onError PG mapping (T1.1)', () => {
  it('test_unhandled_23505_maps_to_409', async () => {
    const res = await postCollection(pgError('23505'));
    expect(res.status).toBe(409);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'conflict' });
  });

  it('test_unhandled_23503_maps_to_422', async () => {
    const res = await postCollection(pgError('23503'));
    expect(res.status).toBe(422);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'foreign_key_violation' });
  });

  it('test_unhandled_40001_maps_to_503_retry_after', async () => {
    const res = await postCollection(pgError('40001'));
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('1');
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'transient_db_error' });
  });

  it('test_unhandled_40P01_maps_to_503', async () => {
    const res = await postCollection(pgError('40P01'));
    expect(res.status).toBe(503);
  });

  it('test_drizzle_wrapped_pg_error_is_mapped', async () => {
    // a Drizzle-wrapped 23505 (code on .cause) still maps to 409
    const res = await postCollection(drizzleWrapped('23505'));
    expect(res.status).toBe(409);
  });

  it('test_non_pg_error_still_500', async () => {
    const res = await postCollection(new Error('boom'));
    expect(res.status).toBe(500); // re-thrown → Hono default, unchanged
  });

  it('test_unmapped_pg_code_still_500', async () => {
    const res = await postCollection(pgError('22P02')); // invalid_text_representation — not mapped
    expect(res.status).toBe(500);
  });

  it('test_http_exception_passes_through', async () => {
    // F-arch-5: a thrown HTTPException keeps its own status/body (not forced 500).
    const res = await postCollection(new HTTPException(418, { message: 'teapot' }));
    expect(res.status).toBe(418);
  });
});
