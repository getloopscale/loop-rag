/**
 * Integration tests — read-only elements API (r4-api-elements T5.1) via real
 * Postgres. Lifecycle: seed via the create boundary → list (cursor, no-dup) →
 * get by id → 404 unknown document → cross-workspace 404 → 422 bad cursor.
 * Skips when LOOPRAG_PG_URI absent.
 */
import type PgBoss from 'pg-boss';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { createApp } from '../../src/server/app.js';
import { createPostgresElementsRepository } from '../../src/server/store/elements-store-pg.js';
import { createTestApp } from './_helpers/auth.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';
import { queueDatabase } from '../support/queue-database.js';

function makeFakeQueue(): PgBoss {
  return {
    ...queueDatabase,
    send: vi.fn(() => Promise.resolve('mock-job-id')),
    stop: vi.fn(() => Promise.resolve()),
    cancel: vi.fn(() => Promise.resolve()),
  } as unknown as PgBoss;
}

async function seedCollection(id: string): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO collections (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `c-${id}`]);
}

async function createMarkdownDoc(app: ReturnType<typeof createApp>, collectionId: string, content: string): Promise<string> {
  const res = await app.request('/v1/documents/raw', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ collection_id: collectionId, name: 'd.md', content, content_format: 'markdown' }),
  });
  return ((await res.json()) as { id: string }).id;
}

interface ElementsPage {
  items: { id: string; index: number; kind: string }[];
  next_cursor: number | null;
}

describeIntegration('Elements read API (T5.1 integration)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_list_elements_by_document_paginated_no_dup', async () => {
    await seedCollection('col_ea1');
    const app = createTestApp({ pool: await getPool(), queue: makeFakeQueue() });
    const docId = await createMarkdownDoc(app, 'col_ea1', '# A\n\n# B\n\n# C\n\n# D');

    const r1 = await app.request(`/v1/documents/${docId}/elements?limit=2`);
    expect(r1.status).toBe(200);
    const p1 = (await r1.json()) as ElementsPage;
    expect(p1.items).toHaveLength(2);
    const r2 = await app.request(`/v1/documents/${docId}/elements?limit=2&cursor=${p1.next_cursor}`);
    const p2 = (await r2.json()) as ElementsPage;
    const i1 = p1.items.map((e) => e.index);
    const i2 = p2.items.map((e) => e.index);
    expect(i1.filter((i) => i2.includes(i))).toEqual([]); // no dup across pages
  });

  it('test_get_element_by_id_and_404', async () => {
    await seedCollection('col_ea2');
    const app = createTestApp({ pool: await getPool(), queue: makeFakeQueue() });
    const docId = await createMarkdownDoc(app, 'col_ea2', '# Only');
    const list = (await (await app.request(`/v1/documents/${docId}/elements`)).json()) as ElementsPage;
    const id = list.items[0]!.id;

    const got = await app.request(`/v1/elements/${id}`);
    expect(got.status).toBe(200);
    expect(((await got.json()) as { kind: string }).kind).toBe('title');

    const missing = await app.request('/v1/elements/elt_missing00000000000000');
    expect(missing.status).toBe(404);
  });

  it('test_list_elements_unknown_document_404', async () => {
    const app = createTestApp({ pool: await getPool(), queue: makeFakeQueue() });
    const res = await app.request('/v1/documents/doc_does_not_exist/elements');
    expect(res.status).toBe(404);
  });

  it('test_cursor_non_integer_422', async () => {
    await seedCollection('col_ea3');
    const app = createTestApp({ pool: await getPool(), queue: makeFakeQueue() });
    const docId = await createMarkdownDoc(app, 'col_ea3', '# A');
    const res = await app.request(`/v1/documents/${docId}/elements?cursor=notanumber`);
    expect(res.status).toBe(422);
  });

  it('test_cross_workspace_element_access_404', async () => {
    // Seed a document + element in a DIFFERENT workspace, then read it as the
    // default test user → 404 (the parent-document workspace gate fires).
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_other', 'other') ON CONFLICT DO NOTHING");
    await pool.query("INSERT INTO collections (id, name, workspace_id) VALUES ('col_other', 'c', 'ws_other') ON CONFLICT DO NOTHING");
    await pool.query(
      "INSERT INTO documents (id, collection_id, workspace_id, status, name, source_type) VALUES ('doc_other', 'col_other', 'ws_other', 'pending', 'd', 'raw')",
    );
    const repo = createPostgresElementsRepository(pool);
    await repo.insertMany('ws_other', 'col_other', [
      {
        id: `elt_${'z'.repeat(24)}`,
        document_id: 'doc_other',
        index: 0,
        location: { kind: 'char_index', start: 0, end: 3 },
        created_at: '2026-06-21T00:00:00.000Z',
        kind: 'text',
        text: 'sec',
      },
    ]);

    const app = createTestApp({ pool, queue: makeFakeQueue() }); // resolves to 'default' workspace
    const res = await app.request(`/v1/elements/elt_${'z'.repeat(24)}`);
    expect(res.status).toBe(404); // cross-workspace → not found, never 200
  });
});
