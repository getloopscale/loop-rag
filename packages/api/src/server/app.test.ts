/**
 * Unit tests for createApp DIP wiring. Absorbs review HIGH H2
 * (F-arch-3 / F-test-6 / F-xval-1): plan T2.1 specified 2 RED tests
 * for createApp wiring that were skipped during /implement. These
 * tests pin the DIP boundary contract without requiring Postgres.
 */
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import { createApp } from './app.js';

describe('createApp DIP wiring (T2.1)', () => {
  it('without pool option, boots with in-memory repo (rc.9 backward compat)', async () => {
    const app = createApp();
    const post = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'wiring-test' }),
    });
    expect(post.status).toBe(201);

    const body = (await post.json()) as { id: string; name: string | null };
    expect(body.id).toMatch(/^col_[a-z0-9]+$/);
    expect(body.name).toBe('wiring-test');

    // Subsequent GET on the same app instance finds the row via in-memory store.
    const get = await app.request(`/v1/collections/${body.id}`);
    expect(get.status).toBe(200);
  });

  it('two createApp() calls without pool produce isolated in-memory stores (F-dom-1 absorbed in rc.9)', async () => {
    const appA = createApp();
    const appB = createApp();

    const created = await appA.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'isolation-test' }),
    });
    const { id } = (await created.json()) as { id: string };

    // appB should NOT see appA's collection — confirms fresh per-call repo
    const cross = await appB.request(`/v1/collections/${id}`);
    expect(cross.status).toBe(404);
  });

  it('with pool option present, attempts to construct PostgresCollectionsRepository', () => {
    // Pass a fake Pool — we never invoke any DB method so a shape stub
    // satisfies createApp's eager construction without opening a real
    // connection. The pg Pool surface is large; we narrow via the
    // already-loose Pool type from pg (no any).
    const fakePool = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as unknown as Pool;
    expect(() => {
      const app = createApp({ pool: fakePool });
      // Successful construction is the assertion; we don't exercise routes here.
      expect(app).toBeDefined();
    }).not.toThrow();
  });
});
