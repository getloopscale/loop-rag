/**
 * M11 ingest-robustness — external_id re-ingest + version bump against REAL
 * Postgres (review CV-01 / plan T4.2 + DoD "proven against real Postgres").
 *
 * Proves on a live DB:
 *  - the `version` column (migration 0015) exists + defaults to 1
 *  - an external_id re-ingest with changed content bumps version 1→2 in place
 *    (real UPDATE + `version + 1` under SELECT FOR UPDATE), verified by raw SELECT
 *  - checkExternalId is workspace-scoped — tenant B cannot resolve tenant A's
 *    document even with the same collection_id + external_id (isolation invariant)
 *
 * Suite SKIPS when LOOPKNOWLEDGE_PG_URI is absent (per describeIntegration).
 */
import type PgBoss from 'pg-boss';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp as createApp } from './_helpers/auth.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

function makeFakeQueue(): PgBoss {
  return {
    send: vi.fn(() => Promise.resolve('mock-job-id')),
    stop: vi.fn(() => Promise.resolve()),
    cancel: vi.fn(() => Promise.resolve()),
  } as unknown as PgBoss;
}

async function seedCollection(collectionId: string, workspaceId = 'default'): Promise<void> {
  const pool = await getPool();
  await pool.query('INSERT INTO collections (id, name, workspace_id) VALUES ($1, $2, $3)', [
    collectionId,
    `test-${collectionId}`,
    workspaceId,
  ]);
}

interface DocBody {
  readonly id: string;
  readonly version: number;
  readonly external_id: string | null;
}

describeIntegration('M11 external_id re-ingest → Postgres', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('re-ingest with changed content bumps version 1→2 in place (raw SELECT confirms)', async () => {
    await seedCollection('col_reingest_pg');
    const app = createApp({ pool: await getPool(), queue: makeFakeQueue() });

    const first = (await (await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_reingest_pg', name: 'd.txt', content: 'v1 body', external_id: 'ext-pg' }),
    })).json()) as DocBody;
    expect(first.version).toBe(1);

    const bumpRes = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_reingest_pg', name: 'd.txt', content: 'v2 body CHANGED', external_id: 'ext-pg' }),
    });
    expect(bumpRes.status).toBe(202);
    expect(bumpRes.headers.get('X-Reingest')).toBe('version-bumped');
    const bumped = (await bumpRes.json()) as DocBody;
    expect(bumped.version).toBe(2);
    expect(bumped.id).toBe(first.id);

    // raw SELECT proves the counter persisted on the real row
    const pool = await getPool();
    const row = await pool.query('SELECT version, status FROM documents WHERE id = $1', [first.id]);
    expect(row.rows[0].version).toBe(2);
    expect(row.rows[0].status).toBe('pending'); // re-queued for the new content
  });

  it('re-ingest of unchanged content is an idempotent no-op (version stays 1)', async () => {
    await seedCollection('col_noop_pg');
    const app = createApp({ pool: await getPool(), queue: makeFakeQueue() });
    const body = JSON.stringify({ collection_id: 'col_noop_pg', name: 'd.txt', content: 'stable', external_id: 'ext-noop' });

    await app.request('/v1/documents/raw', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    const res = await app.request('/v1/documents/raw', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    expect(res.status).toBe(200);
    const doc = (await res.json()) as DocBody;
    expect(doc.version).toBe(1);
  });

  it('checkExternalId is workspace-scoped — tenant B cannot resolve tenant A document', async () => {
    // seed a second workspace + a doc owned by 'default' in col_iso
    const pool = await getPool();
    await pool.query("INSERT INTO workspaces (id, name) VALUES ('ws_b', 'Tenant B') ON CONFLICT (id) DO NOTHING");
    await seedCollection('col_iso', 'default');
    const repo = createPostgresDocumentsRepository(pool);

    const owned = await repo.create('default', {
      collection_id: 'col_iso', name: 'd.txt', source_type: 'raw', source_uri: null,
      sha256_hash: 'iso-hash', external_id: 'ext-iso',
    });

    // same collection + external_id but the WRONG workspace → not found (isolation)
    expect(await repo.checkExternalId('ws_b', 'col_iso', 'ext-iso')).toBeUndefined();
    // the owning workspace resolves it
    expect(await repo.checkExternalId('default', 'col_iso', 'ext-iso')).toMatchObject({ id: owned.id });
    // a cross-tenant bump attempt returns undefined (no mutation)
    expect(
      await repo.updateWithVersionBump('ws_b', owned.id, {
        collection_id: 'col_iso', name: 'x', source_type: 'raw', source_uri: null, sha256_hash: 'other', external_id: 'ext-iso',
      }),
    ).toBeUndefined();
  });
});
