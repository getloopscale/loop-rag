/**
 * M9 review HIGH-2 — a collection UPDATE bumps the cache epoch (a metadata
 * change can alter filter validation → invalidate filter-keyed cached answers).
 */
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createInMemoryCollectionsRepository } from '../../src/server/store/collections-store.js';

describe('PATCH /v1/collections/:id — cache epoch bump (M9 review HIGH-2)', () => {
  it('increments cache_epoch on update', async () => {
    const repo = createInMemoryCollectionsRepository();
    const app = createApp({ collectionsRepository: repo });

    const created = (await (
      await app.request('/v1/collections', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'c' }),
      })
    ).json()) as { id: string; cache_epoch: number };
    expect(created.cache_epoch).toBe(0);

    await app.request(`/v1/collections/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'renamed' }),
    });

    const after = (await (await app.request(`/v1/collections/${created.id}`)).json()) as {
      cache_epoch: number;
    };
    expect(after.cache_epoch).toBe(1); // bumped by the PATCH handler
  });
});
