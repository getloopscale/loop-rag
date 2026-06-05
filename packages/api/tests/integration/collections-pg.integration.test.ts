/**
 * Integration tests — @usetheo/rag-api collections via real Postgres.
 *
 * 9 scenarios:
 *   1-4. POST mirrors contract behavior (id, name echo, two POSTs distinct, no body)
 *   5.   GET list reflects inserted rows
 *   6.   GET by_id roundtrip + 404
 *   7.   PATCH rename + 404
 *   8.   DELETE removes + 404 + idempotent
 *   9.   persistence_roundtrip — POST then raw SELECT confirms row persisted
 *
 * All scenarios use createApp({pool}) so the entire stack (handler → repo →
 * drizzle → pg → Postgres) is exercised. Sub-case 9 also opens a raw
 * pool.query() in parallel to assert the row exists at the DB layer
 * independent of the HTTP read path — proves persistence, not just
 * round-tripping through a Map.
 *
 * Suite skips when THEORAG_PG_URI is absent (per describeIntegration).
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';

import { closePool, getPool, truncateAll } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

interface CollectionBody {
  id: string;
  name: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

interface ListBody {
  items: CollectionBody[];
}

interface NotFoundBody {
  error: string;
  id: string;
}

async function postCollection(
  app: ReturnType<typeof createApp>,
  body: object = {},
): Promise<CollectionBody> {
  const res = await app.request('/v1/collections', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as CollectionBody;
}

describeIntegration('PostgresCollectionsRepository — @usetheo/rag-api integration suite', () => {
  beforeEach(async () => {
    await truncateAll();
  });

  afterAll(async () => {
    await closePool();
  });

  // 1
  it('POST without body returns 201 with id:col_<cuid2>, name:null, default metadata, ISO created_at', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const body = await postCollection(app);

    expect(body.id).toMatch(/^col_[a-z0-9]+$/);
    expect(body.id.length).toBeGreaterThanOrEqual(8);
    expect(body.name).toBeNull();
    expect(body.metadata).toEqual({});
    expect(() => new Date(body.created_at).toISOString()).not.toThrow();
  });

  // 2
  it('POST echoes a provided name', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const body = await postCollection(app, { name: 'docs-internal' });

    expect(body.name).toBe('docs-internal');
  });

  // 3
  it('two POSTs return different ids (cuid2 uniqueness)', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const a = await postCollection(app, { name: 'one' });
    const b = await postCollection(app, { name: 'two' });

    expect(a.id).not.toBe(b.id);
  });

  // 4
  it('POST round-trips a metadata payload through Postgres', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const meta = { tier: 'gold', owner: 'paulo' };
    const created = await postCollection(app, { name: 'with-meta', metadata: meta });
    expect(created.metadata).toEqual(meta);
  });

  // 5
  it('GET /v1/collections returns items previously POSTed in stable order', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    await postCollection(app, { name: 'a' });
    await postCollection(app, { name: 'b' });

    const res = await app.request('/v1/collections');
    expect(res.status).toBe(200);
    const body = (await res.json()) as ListBody;
    expect(body.items).toHaveLength(2);
    expect(body.items.map((c) => c.name)).toEqual(['a', 'b']);
  });

  // 6
  it('GET /v1/collections/:id returns 200 for existing + 404 for unknown', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const created = await postCollection(app, { name: 'gettable' });

    const okRes = await app.request(`/v1/collections/${created.id}`);
    expect(okRes.status).toBe(200);
    const got = (await okRes.json()) as CollectionBody;
    expect(got.id).toBe(created.id);
    expect(got.name).toBe('gettable');

    const missingRes = await app.request('/v1/collections/col_doesnotexist');
    expect(missingRes.status).toBe(404);
    const err = (await missingRes.json()) as NotFoundBody;
    expect(err.error).toBe('collection_not_found');
    expect(err.id).toBe('col_doesnotexist');
  });

  // 7
  it('PATCH /v1/collections/:id renames + 404 for unknown id', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const created = await postCollection(app, { name: 'before' });

    const patchRes = await app.request(`/v1/collections/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'after' }),
    });
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as CollectionBody;
    expect(updated.name).toBe('after');

    const missing = await app.request('/v1/collections/col_doesnotexist', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x' }),
    });
    expect(missing.status).toBe(404);
  });

  // 8
  it('DELETE /v1/collections/:id removes + 404 on second delete (non-idempotent at HTTP layer per slice-mínimo)', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const created = await postCollection(app, { name: 'temp' });

    const delRes = await app.request(`/v1/collections/${created.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(204);

    const followRes = await app.request(`/v1/collections/${created.id}`);
    expect(followRes.status).toBe(404);

    const secondDel = await app.request(`/v1/collections/${created.id}`, { method: 'DELETE' });
    expect(secondDel.status).toBe(404);
  });

  // 9 — persistence_roundtrip via raw SELECT (the key proof of persistence)
  it('persistence_roundtrip — POST then raw pool.query SELECT confirms row stored', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const created = await postCollection(app, { name: 'pg-roundtrip' });

    const result = await pool.query<{ id: string; name: string }>(
      'SELECT id, name FROM collections WHERE id = $1',
      [created.id],
    );

    expect(result.rowCount).toBe(1);
    expect(result.rows[0]?.id).toBe(created.id);
    // Real (non-null) name maps straight through to DB column
    expect(result.rows[0]?.name).toBe('pg-roundtrip');
  });

  // 9b — synthetic name (EC-2 invariant): POST with null name persists synthetic in DB but reads back null via API
  it('persistence_roundtrip with null name — synthetic stored in DB, mapRow reverses for HTTP', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const created = await postCollection(app);
    expect(created.name).toBeNull();

    const result = await pool.query<{ id: string; name: string }>(
      'SELECT id, name FROM collections WHERE id = $1',
      [created.id],
    );
    expect(result.rowCount).toBe(1);
    const expectedSynthetic = `unnamed-${created.id.slice(-8)}`;
    expect(result.rows[0]?.name).toBe(expectedSynthetic);

    // HTTP read returns null (reverse mapping)
    const getRes = await app.request(`/v1/collections/${created.id}`);
    const got = (await getRes.json()) as CollectionBody;
    expect(got.name).toBeNull();
  });
});
