import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';

describe('POST /v1/collections — R4.1 slice mínimo contract', () => {
  it('returns 201 with body { id: col_<cuid2>, name: null, created_at: ISO }', async () => {
    const app = createApp();

    const res = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; name: string | null; created_at: string };
    expect(body.id).toMatch(/^col_[a-z0-9]+$/);
    expect(body.id.length).toBeGreaterThanOrEqual(8);
    expect(body.name).toBeNull();
    expect(() => new Date(body.created_at).toISOString()).not.toThrow();
  });

  it('echoes a provided name', async () => {
    const app = createApp();

    const res = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'docs-internal' }),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; name: string | null };
    expect(body.name).toBe('docs-internal');
  });

  it('two consecutive calls return DIFFERENT ids (cuid2 wired, not hard-coded)', async () => {
    const app = createApp();

    const res1 = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    const res2 = await app.request('/v1/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });

    const body1 = (await res1.json()) as { id: string };
    const body2 = (await res2.json()) as { id: string };
    expect(body1.id).not.toBe(body2.id);
  });

  it('responds 201 even with no body / no content-type', async () => {
    const app = createApp();

    const res = await app.request('/v1/collections', { method: 'POST' });

    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string };
    expect(body.id).toMatch(/^col_/);
  });
});
