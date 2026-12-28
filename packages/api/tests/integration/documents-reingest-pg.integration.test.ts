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
 * Suite SKIPS when LOOPRAG_PG_URI is absent (per describeIntegration).
 */
import type PgBoss from 'pg-boss';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp as createApp } from './_helpers/auth.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';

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

// Issue #71 — optimistic CAS on the re-ingest path: updateIfUnchanged only
// writes when the row still matches the observed (status, job_id); a concurrent
// change is reported as `conflict` instead of clobbering. Proven with a real
// two-connection race.
describeIntegration('issue #71 — updateIfUnchanged optimistic concurrency', () => {
  setupCleanDb({ beforeEach, afterAll });

  const DOC = 'doc_cas71_target';
  async function seedReady(jobId: string | null): Promise<{ id: string }> {
    await seedCollection('col_cas71');
    const pool = await getPool();
    const meta = jobId === null ? {} : { job_id: jobId };
    await pool.query(
      "INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, metadata) VALUES ($1,'default','col_cas71','ready','d','raw',$2::jsonb)",
      [DOC, JSON.stringify(meta)],
    );
    return { id: DOC };
  }

  it('updates when the observed status + job_id still match', async () => {
    const repo = createPostgresDocumentsRepository(await getPool());
    const { id } = await seedReady(null);
    const res = await repo.updateIfUnchanged('default', id, { status: 'pending', metadata: { job_id: 'J-new' } }, { status: 'ready', jobId: null });
    expect(res.outcome).toBe('updated');
    if (res.outcome === 'updated') expect(res.document.status).toBe('pending');
  });

  it('conflicts when the status changed out-of-band', async () => {
    const repo = createPostgresDocumentsRepository(await getPool());
    const { id } = await seedReady(null);
    await (await getPool()).query("UPDATE documents SET status='pending' WHERE id=$1", [id]);
    const res = await repo.updateIfUnchanged('default', id, { status: 'pending' }, { status: 'ready', jobId: null });
    expect(res.outcome).toBe('conflict');
  });

  it('conflicts when the job_id changed out-of-band', async () => {
    const repo = createPostgresDocumentsRepository(await getPool());
    const { id } = await seedReady('J1');
    await (await getPool()).query("UPDATE documents SET metadata='{\"job_id\":\"J2\"}'::jsonb WHERE id=$1", [id]);
    const res = await repo.updateIfUnchanged('default', id, { status: 'pending' }, { status: 'ready', jobId: 'J1' });
    expect(res.outcome).toBe('conflict');
  });

  it('reports not_found for a missing id', async () => {
    const repo = createPostgresDocumentsRepository(await getPool());
    await seedCollection('col_cas71');
    const res = await repo.updateIfUnchanged('default', 'doc_does_not_exist_000000000', { status: 'pending' }, { status: 'ready', jobId: null });
    expect(res.outcome).toBe('not_found');
  });

  it('CONCURRENCY: two racing re-ingests on one doc → exactly one updated, one conflict (FOR UPDATE serializes)', async () => {
    const repo = createPostgresDocumentsRepository(await getPool());
    const { id } = await seedReady(null);
    const [a, b] = await Promise.all([
      repo.updateIfUnchanged('default', id, { status: 'pending', metadata: { job_id: 'JA' } }, { status: 'ready', jobId: null }),
      repo.updateIfUnchanged('default', id, { status: 'pending', metadata: { job_id: 'JB' } }, { status: 'ready', jobId: null }),
    ]);
    expect([a.outcome, b.outcome].sort()).toEqual(['conflict', 'updated']);

    // No partial clobber: the persisted job_id is EXACTLY the winner's — the
    // loser's write never fired (its 'conflict' means the UPDATE was skipped).
    const winner = a.outcome === 'updated' ? a : b;
    if (winner.outcome !== 'updated') throw new Error('unreachable: no winner');
    const row = await (await getPool()).query<{ ingest_job_id: string | null }>(
      'SELECT ingest_job_id FROM documents WHERE id = $1',
      [id],
    );
    const persistedJobId = row.rows[0]?.ingest_job_id;
    expect(persistedJobId).toBe((winner.document.metadata as { job_id?: string }).job_id);
    expect(['JA', 'JB']).toContain(persistedJobId);
  });
});

// Issue #74 — re-ingest of a non-`ready` document against REAL Postgres: every
// source state ends in `pending` with one FRESH job (never 500, never stuck);
// `deleting` is a typed 409. HTTP-level via createApp so the handler enqueue
// policy + the deleting fail-fast are proven end-to-end on real PG — the exact
// path the in-memory suite masked.
describeIntegration('issue #74 — PUT re-ingest of a non-ready doc → Postgres', () => {
  setupCleanDb({ beforeEach, afterAll });

  const DOC = 'doc_reingest74';
  async function seedState(status: 'pending' | 'processing' | 'failed' | 'deleting', jobId: string | null): Promise<void> {
    await seedCollection('col_r74');
    const pool = await getPool();
    const meta = jobId === null ? {} : { job_id: jobId };
    await pool.query(
      "INSERT INTO documents (id, workspace_id, collection_id, status, name, source_type, metadata) VALUES ($1,'default','col_r74',$2,'d','raw',$3::jsonb)",
      [DOC, status, JSON.stringify(meta)],
    );
  }
  async function persistedJobId(): Promise<unknown> {
    const row = await (await getPool()).query<{ ingest_job_id: string | null }>(
      'SELECT ingest_job_id FROM documents WHERE id = $1',
      [DOC],
    );
    return row.rows[0]?.ingest_job_id;
  }

  it('re-ingest of a `processing` doc → 202, cancels the in-flight job, ends `pending` with one fresh non-empty job_id', async () => {
    await seedState('processing', 'job-old');
    const queue = makeFakeQueue();
    const app = createApp({ pool: await getPool(), queue });
    const res = await app.request(`/v1/documents/${DOC}/raw`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'fresh real-pg content' }),
    });
    expect(res.status).toBe(202);
    expect(queue.cancel).toHaveBeenCalledWith('ingest_document', 'job-old');
    expect(queue.send).toHaveBeenCalledOnce();
    const pool = await getPool();
    const row = await pool.query('SELECT status FROM documents WHERE id = $1', [DOC]);
    expect(row.rows[0].status).toBe('pending');
    const jid = await persistedJobId();
    expect(typeof jid).toBe('string');
    expect((jid as string).length).toBeGreaterThan(0); // EC-2: never a null job_id
  });

  it('re-ingest of a `failed` doc carrying a stale job_id → 202, no cancel, one fresh job overwrites the stale id (EC-3)', async () => {
    await seedState('failed', 'stale-old');
    const queue = makeFakeQueue();
    const app = createApp({ pool: await getPool(), queue });
    const res = await app.request(`/v1/documents/${DOC}/raw`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'retry content' }),
    });
    expect(res.status).toBe(202);
    expect(queue.cancel).not.toHaveBeenCalled(); // failed is not cancellable
    expect(queue.send).toHaveBeenCalledOnce();
    const jid = await persistedJobId();
    expect(jid).not.toBe('stale-old'); // overwritten by the fresh job
    expect(typeof jid).toBe('string');
  });

  it('re-ingest of a `pending` doc via /url → 202, ends `pending` with one fresh job', async () => {
    await seedState('pending', 'job-queued');
    const queue = makeFakeQueue();
    // Inject a resolving fetcher + fake DNS so the /url path is deterministic
    // and sandbox-independent (the real network can't reach example.com here).
    const app = createApp({
      pool: await getPool(),
      queue,
      documentsFetcher: () => Promise.resolve('fetched real-pg content'),
      documentsDnsResolver: { resolve4: () => Promise.resolve(['93.184.216.34']), resolve6: () => Promise.resolve([]) },
    });
    const res = await app.request(`/v1/documents/${DOC}/url`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/doc' }),
    });
    expect(res.status).toBe(202);
    expect(queue.send).toHaveBeenCalledOnce();
    const pool = await getPool();
    const row = await pool.query('SELECT status FROM documents WHERE id = $1', [DOC]);
    expect(row.rows[0].status).toBe('pending');
  });

  it('re-ingest of a `deleting` doc → 409 document_deleting, no cancel, no enqueue, NEVER a 500 (EC-1)', async () => {
    await seedState('deleting', null);
    const queue = makeFakeQueue();
    const app = createApp({ pool: await getPool(), queue });
    const res = await app.request(`/v1/documents/${DOC}/raw`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'no-op' }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('document_deleting');
    expect(queue.send).not.toHaveBeenCalled();
    expect(queue.cancel).not.toHaveBeenCalled();
  });

  it('CONCURRENCY (EC-4): two racing re-ingests of a `processing` doc → exactly one updated, one conflict (FOR UPDATE serializes the new edge)', async () => {
    await seedState('processing', 'job-old');
    const repo = createPostgresDocumentsRepository(await getPool());
    const [a, b] = await Promise.all([
      repo.updateIfUnchanged('default', DOC, { status: 'pending', metadata: { job_id: 'JA' } }, { status: 'processing', jobId: 'job-old' }),
      repo.updateIfUnchanged('default', DOC, { status: 'pending', metadata: { job_id: 'JB' } }, { status: 'processing', jobId: 'job-old' }),
    ]);
    expect([a.outcome, b.outcome].sort()).toEqual(['conflict', 'updated']);
  });

  // Issue #76 — PUT /file at #71/#74 parity, proven end-to-end against real PG:
  // re-ingest a `processing` doc via multipart /file → 202, cancels the in-flight
  // job, ends `pending` with one fresh non-empty job_id (via the CAS + clear).
  it('PUT /file re-ingest of a `processing` doc → 202, ends `pending` with one fresh job (#76)', async () => {
    await seedState('processing', 'job-old');
    const queue = makeFakeQueue();
    const app = createApp({ pool: await getPool(), queue });
    const form = new FormData();
    form.append('file', new Blob(['fresh file content'], { type: 'text/plain' }), 'u.txt');
    const res = await app.request(`/v1/documents/${DOC}/file`, { method: 'PUT', body: form });
    expect(res.status).toBe(202);
    expect(queue.cancel).toHaveBeenCalledWith('ingest_document', 'job-old');
    expect(queue.send).toHaveBeenCalledOnce();
    const pool = await getPool();
    const row = await pool.query('SELECT status FROM documents WHERE id = $1', [DOC]);
    expect(row.rows[0].status).toBe('pending');
    const jid = await persistedJobId();
    expect(typeof jid).toBe('string');
    expect((jid as string).length).toBeGreaterThan(0);
  });
});
