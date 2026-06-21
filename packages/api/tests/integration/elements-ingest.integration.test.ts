/**
 * Integration tests — element extraction at the document-creation boundary
 * (r4-api-elements T4.1/T4.2) via real Postgres. Uploads a document and asserts
 * elements were extracted + persisted, the runtime counter fired (pillar c),
 * and re-upload replaces elements (T4.2). Skips when LOOPKNOWLEDGE_PG_URI absent.
 */
import type PgBoss from 'pg-boss';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { createTestApp as createApp } from './_helpers/auth.js';
import { elementMetrics } from '../../src/server/ingest/element-ingest.js';
import { createPostgresElementsRepository } from '../../src/server/store/elements-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

function makeFakeQueue(): PgBoss {
  return {
    send: vi.fn(() => Promise.resolve('mock-job-id')),
    stop: vi.fn(() => Promise.resolve()),
    cancel: vi.fn(() => Promise.resolve()),
  } as unknown as PgBoss;
}

async function seedCollection(id: string): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO collections (id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, `c-${id}`]);
}

interface DocBody {
  id: string;
}

describeIntegration('Element ingest at create boundary (T4.1/T4.2 integration)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_upload_markdown_document_then_list_elements', async () => {
    await seedCollection('col_ei1');
    const app = createApp({ pool: await getPool(), queue: makeFakeQueue() });
    const before = elementMetrics.extracted_total;

    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_ei1',
        name: 'doc.md',
        content: '# Title\n\nA paragraph.',
        content_format: 'markdown',
      }),
    });
    expect(res.status).toBe(202);
    const doc = (await res.json()) as DocBody;

    const repo = createPostgresElementsRepository(await getPool());
    const { items } = await repo.listByDocumentId(doc.id);
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items.some((e) => e.kind === 'title')).toBe(true);
    // pillar (c): the runtime counter fired during the ingest workload.
    expect(elementMetrics.extracted_total).toBeGreaterThan(before);
  });

  it('test_reupload_document_replaces_elements', async () => {
    await seedCollection('col_ei2');
    const app = createApp({ pool: await getPool(), queue: makeFakeQueue() });
    const repo = createPostgresElementsRepository(await getPool());

    const first = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_ei2', name: 'r.md', content: '# One', content_format: 'markdown' }),
    });
    const doc = (await first.json()) as DocBody;
    const initial = (await repo.listByDocumentId(doc.id)).items;
    expect(initial.length).toBeGreaterThanOrEqual(1);

    // PUT /raw replaces content → T4.2 deletes old elements then re-extracts.
    const put = await app.request(`/v1/documents/${doc.id}/raw`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '# A\n\n# B\n\n# C', content_format: 'markdown' }),
    });
    expect(put.status).toBe(202);
    const after = (await repo.listByDocumentId(doc.id)).items;
    // new content has 3 titles; old single-title element must be gone (no stale rows).
    expect(after.filter((e) => e.kind === 'title').length).toBe(3);
  });
});
