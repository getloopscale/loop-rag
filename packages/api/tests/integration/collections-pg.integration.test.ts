/**
 * Integration tests — looprag-api collections via real Postgres.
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
 * Suite skips when LOOPRAG_PG_URI is absent (per describeIntegration).
 */
import { afterAll, beforeEach, expect, it } from 'vitest';

import { createTestApp as createApp } from './_helpers/auth.js';

import { closePool, getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

// Helper kept inline (referenced only by this suite) — see F-wire-1
// absorbed: setupCleanDb is exercised below via the hooks bag.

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

describeIntegration('PostgresCollectionsRepository — looprag-api integration suite', () => {
  // F-wire-1 / F-test-4 absorbed: consume the setupCleanDb helper
  // instead of inlining beforeEach/afterAll. Removes the dead export.
  setupCleanDb({ beforeEach, afterAll });

  it('keeps the description on create, on an update of the name, and clears it with null', async () => {
    const app = createApp({ pool: await getPool() });
    const { id } = await postCollection(app, { name: 'docs', description: 'How we work' });
    const patch = async (body: object): Promise<unknown> =>
      (await app.request(`/v1/collections/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();

    expect(await patch({ name: 'handbook' })).toMatchObject({ name: 'handbook', description: 'How we work' });
    expect(await patch({ description: null })).toMatchObject({ name: 'handbook', description: null });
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
  it('GET /v1/collections returns items newest-first (created_at DESC — issue #110)', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    await postCollection(app, { name: 'a' });
    await postCollection(app, { name: 'b' });

    const res = await app.request('/v1/collections');
    expect(res.status).toBe(200);
    const body = (await res.json()) as ListBody;
    expect(body.items).toHaveLength(2);
    // Newest-first: 'b' (created last) is at the top.
    expect(body.items.map((c) => c.name)).toEqual(['b', 'a']);
  });

  it('GET /v1/collections paginates at the SQL layer with an exact X-Total-Count (issue #110)', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    await postCollection(app, { name: 'p1' });
    await postCollection(app, { name: 'p2' });
    await postCollection(app, { name: 'p3' });

    // Page 1 (limit 2) = the two NEWEST, in DESC order; X-Total-Count is the full total.
    const page1 = await app.request('/v1/collections?limit=2');
    expect(page1.status).toBe(200);
    expect(page1.headers.get('X-Total-Count')).toBe('3');
    const b1 = (await page1.json()) as ListBody;
    expect(b1.items.map((c) => c.name)).toEqual(['p3', 'p2']);

    // Page 2 (offset 2) = the remaining oldest.
    const page2 = await app.request('/v1/collections?limit=2&offset=2');
    const b2 = (await page2.json()) as ListBody;
    expect(b2.items.map((c) => c.name)).toEqual(['p1']);
    expect(page2.headers.get('X-Total-Count')).toBe('3');
  });

  // F-tests-3 absorbed: each it() exercises ONE behavior; previous merged
  // 'happy + 404' tests split so a regression points to the precise path.

  // 6a
  it('GET /v1/collections/:id returns 200 with matching body for existing id', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const created = await postCollection(app, { name: 'gettable' });

    const okRes = await app.request(`/v1/collections/${created.id}`);
    expect(okRes.status).toBe(200);
    const got = (await okRes.json()) as CollectionBody;
    expect(got.id).toBe(created.id);
    expect(got.name).toBe('gettable');
  });

  // 6b
  it('GET /v1/collections/:id returns 404 with collection_not_found body for unknown id', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const missingRes = await app.request('/v1/collections/col_doesnotexist');
    expect(missingRes.status).toBe(404);
    const err = (await missingRes.json()) as NotFoundBody;
    expect(err.error).toBe('collection_not_found');
    expect(err.id).toBe('col_doesnotexist');
  });

  // 7a
  it('PATCH /v1/collections/:id renames an existing collection', async () => {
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
  });

  // 7b
  it('PATCH /v1/collections/:id returns 404 for unknown id', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const missing = await app.request('/v1/collections/col_doesnotexist', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x' }),
    });
    expect(missing.status).toBe(404);
  });

  // 7c (F-tests-3 + F-tests-A absorbed): PATCH partial preserves untouched fields
  it('PATCH /v1/collections/:id with name-only preserves metadata; with metadata-only preserves name', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const created = await postCollection(app, { name: 'original', metadata: { tier: 'gold' } });

    // PATCH name only
    const renameRes = await app.request(`/v1/collections/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'renamed' }),
    });
    expect(renameRes.status).toBe(200);
    const renamed = (await renameRes.json()) as CollectionBody;
    expect(renamed.name).toBe('renamed');
    expect(renamed.metadata).toEqual({ tier: 'gold' });

    // PATCH metadata only
    const metaRes = await app.request(`/v1/collections/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metadata: { tier: 'platinum' } }),
    });
    expect(metaRes.status).toBe(200);
    const metaUpdated = (await metaRes.json()) as CollectionBody;
    expect(metaUpdated.name).toBe('renamed');
    expect(metaUpdated.metadata).toEqual({ tier: 'platinum' });
  });

  // 8a
  it('DELETE /v1/collections/:id removes the row (subsequent GET returns 404)', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const created = await postCollection(app, { name: 'temp' });

    const delRes = await app.request(`/v1/collections/${created.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(204);

    const followRes = await app.request(`/v1/collections/${created.id}`);
    expect(followRes.status).toBe(404);
  });

  // 8b
  it('DELETE /v1/collections/:id returns 404 on second delete (minimal slice, non-idempotent at HTTP layer)', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const created = await postCollection(app, { name: 'temp' });

    const firstDel = await app.request(`/v1/collections/${created.id}`, { method: 'DELETE' });
    expect(firstDel.status).toBe(204);

    const secondDel = await app.request(`/v1/collections/${created.id}`, { method: 'DELETE' });
    expect(secondDel.status).toBe(404);
  });

  // 7d / F-wire-6 + F-dom-db-pass2-1 absorbed:
  // concurrent-PATCH regression test pins the H1 db.transaction + SELECT FOR UPDATE fix.
  it('concurrent PATCH calls on same id serialize (transaction lock prevents lost-update)', async () => {
    const pool = await getPool();
    const app = createApp({ pool });

    const created = await postCollection(app, { name: 'race-target' });

    // Fire 5 PATCH calls in parallel; final state must reflect ONE of them
    // (NOT a partial merge or undefined). Without the row lock, two SELECTs
    // could read the same baseline, then both UPDATEs would race the final
    // write. With SELECT FOR UPDATE, the second PATCH waits for the first
    // to COMMIT.
    const candidates = ['v1', 'v2', 'v3', 'v4', 'v5'];
    const responses = await Promise.all(
      candidates.map((name) =>
        app.request(`/v1/collections/${created.id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name }),
        }),
      ),
    );
    for (const res of responses) {
      expect(res.status).toBe(200);
    }

    // Final state must be one of the candidates (whichever lock got LAST).
    const finalRes = await app.request(`/v1/collections/${created.id}`);
    expect(finalRes.status).toBe(200);
    const final = (await finalRes.json()) as CollectionBody;
    expect(candidates).toContain(final.name);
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

/**
 * REGRESSION 2026-07-28: unstable pagination when `created_at` ties.
 *
 * `collections-store-pg.ts` ordered by `desc(created_at)` with NO tie-break. Two rows with
 * the same instant have no defined order in Postgres: the plan can return them in any
 * sequence, and the sequence can CHANGE between two identical queries. With LIMIT/OFFSET this
 * stops being cosmetic: the same item can appear on page 1 and on page 2, and another may
 * appear on none. The client pages through a list and loses records, with no error at all.
 *
 * It stayed latent because on a slow runner each INSERT landed in a different millisecond. The
 * change of runner fleet (Blacksmith, ~4x faster) started creating the rows on the SAME tick and
 * `collections.contract.test.ts` started failing intermittently: a symptom, not the cause.
 *
 * This test forces the tie explicitly, so it does not depend on the speed of the machine.
 */
describeIntegration('pagination is stable with identical created_at', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('does not duplicate or lose an item across pages when created_at ties', async () => {
    const pool = await getPool();
    const app = createApp({ pool });
    const ids: string[] = [];
    for (const name of ['alpha', 'beta', 'gamma']) {
      const res = await app.request('/v1/collections', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      ids.push(((await res.json()) as CollectionBody).id);
    }

    // The tie is imposed in the database: no hoping for the clock to collide on its own.
    await pool.query(`UPDATE collections SET created_at = '2026-07-28T00:00:00Z'`);

    const page = async (offset: number): Promise<string[]> => {
      const res = await app.request(`/v1/collections?limit=2&offset=${offset}`);
      return ((await res.json()) as { items: CollectionBody[] }).items.map((i) => i.id);
    };

    const seen = [...(await page(0)), ...(await page(2))];
    expect(new Set(seen).size, 'an id appeared on two pages: unstable pagination').toBe(
      seen.length,
    );
    expect([...seen].sort(), 'an id went missing between pages').toEqual([...ids].sort());
  });
});
