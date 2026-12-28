/**
 * Integration tests — looprag-api documents via real Postgres + pgvector.
 *
 * 8 scenarios cover the HTTP→Postgres path:
 *   1. POST raw → Postgres row inserted (raw SELECT verifies)
 *   2. POST raw idempotency cached → 200 X-Idempotent:cached
 *   3. EC-2 race: concurrent POST x5 same content → all return SAME id
 *      (exercises the partial unique idx `documents_collection_sha256_unique`
 *      in REAL Postgres + the handler 23505 unwrap path)
 *   4. GET list filters by ?collection_id
 *   5. GET by_id 200 + 404 document_not_found
 *   6. PATCH metadata + 404 unknown
 *   7. DELETE cascades + 404 after
 *   8. POST raw without queue → 503 queue_unavailable
 *
 * DEFERRED (require worker pipeline.ingest wiring at backlog slice
 * `r4-api-worker-pipeline-wiring`):
 *  - full ingest happy-path polling until status='ready'
 *  - PATCH content re-ingests (status returns to pending)
 *  - DELETE cascades chunks + embeddings (no chunks emitted yet —
 *    placeholder executeStage doesn't produce them)
 *  - POST /retry endpoint (deferred at T4.2 → r4-api-documents-retry-endpoint)
 *  - mode=hi_res 422 validation (handler doesn't carry mode yet — defer)
 *
 * Suite skips when LOOPRAG_PG_URI is absent (per describeIntegration).
 */
import type PgBoss from 'pg-boss';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { createTestApp as createApp } from './_helpers/auth.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';
import { queueDatabase } from '../support/queue-database.js';

interface DocumentBody {
  id: string;
  collection_id: string;
  status: string;
  name: string;
  source_type: string;
  source_uri: string | null;
  sha256_hash: string;
  idempotency_key: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

interface NotFoundBody {
  error: string;
  id: string;
}

function makeFakeQueue(): PgBoss {
  return {
    ...queueDatabase,
    send: vi.fn(() => Promise.resolve('mock-job-id')),
    stop: vi.fn(() => Promise.resolve()),
    cancel: vi.fn(() => Promise.resolve()),
  } as unknown as PgBoss;
}

async function seedCollection(collectionId: string): Promise<void> {
  const pool = await getPool();
  await pool.query(
    "INSERT INTO collections (id, name) VALUES ($1, $2)",
    [collectionId, `test-${collectionId}`],
  );
}

describeIntegration('Documents HTTP → Postgres (T5.1 integration)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('1. POST raw inserts a documents row visible via raw SELECT', async () => {
    await seedCollection('col_int1');
    const queue = makeFakeQueue();
    const pool = await getPool();
    const app = createApp({ pool, queue });

    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_int1',
        name: 'hello.txt',
        content: 'hello world integration',
      }),
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as DocumentBody;
    expect(body.id).toMatch(/^doc_/);

    const rows = await pool.query(
      "SELECT id, collection_id, status, sha256_hash FROM documents WHERE id = $1",
      [body.id],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0]).toMatchObject({
      id: body.id,
      collection_id: 'col_int1',
      status: 'pending',
      sha256_hash: body.sha256_hash,
    });
    expect(queue.send).toHaveBeenCalledOnce();
  });

  it('2. POST raw same content returns 200 X-Idempotent:cached (Postgres-backed dedupe)', async () => {
    await seedCollection('col_idem');
    const queue = makeFakeQueue();
    const pool = await getPool();
    const app = createApp({ pool, queue });
    const payload = JSON.stringify({
      collection_id: 'col_idem',
      name: 'dup.txt',
      content: 'same content',
    });

    const first = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    expect(first.status).toBe(202);
    const firstBody = (await first.json()) as DocumentBody;

    const second = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    expect(second.status).toBe(200);
    expect(second.headers.get('X-Idempotent')).toBe('cached');
    const secondBody = (await second.json()) as DocumentBody;
    expect(secondBody.id).toBe(firstBody.id);

    const count = await pool.query<{ count: string }>(
      "SELECT count(*) FROM documents WHERE collection_id = $1",
      ['col_idem'],
    );
    expect(count.rows[0]?.count).toBe('1');
  });

  it('3. EC-2 race: concurrent POST x10 same content all return SAME id (real Postgres unique idx)', async () => {
    // F-tests-1 absorbed: bumped from 5 → 10 concurrent requests. The
    // in-process Hono `app.request` path runs through microtask scheduling
    // so 5 was on the floor of useful concurrency; 10 doubles the
    // confidence that the partial unique idx + isUniqueViolation recovery
    // path holds under contention without doubling test runtime.
    await seedCollection('col_race');
    const queue = makeFakeQueue();
    const pool = await getPool();
    const app = createApp({ pool, queue });
    const payload = JSON.stringify({
      collection_id: 'col_race',
      name: 'race.txt',
      content: 'race content under concurrent load',
    });

    const CONCURRENT = 10;
    const requests = Array.from({ length: CONCURRENT }, () =>
      app.request('/v1/documents/raw', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
      }),
    );
    const responses = await Promise.all(requests);
    const bodies = (await Promise.all(
      responses.map((r) => r.json()),
    )) as DocumentBody[];

    // All CONCURRENT must converge on the SAME id — EC-2 race recovery
    // path (some return 202 first-writer, the rest return 200 cached OR
    // cached-via-race-recovery; all same doc id).
    const ids = new Set(bodies.map((b) => b.id));
    expect(ids.size).toBe(1);

    // Exactly 1 row in Postgres
    const count = await pool.query<{ count: string }>(
      "SELECT count(*) FROM documents WHERE collection_id = $1",
      ['col_race'],
    );
    expect(count.rows[0]?.count).toBe('1');
  });

  it('4. GET /v1/documents filters by ?collection_id', async () => {
    await seedCollection('col_a');
    await seedCollection('col_b');
    const queue = makeFakeQueue();
    const pool = await getPool();
    const app = createApp({ pool, queue });

    await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_a', name: 'a.txt', content: 'a' }),
    });
    await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_b', name: 'b.txt', content: 'b' }),
    });

    const all = await app.request('/v1/documents');
    const allBody = (await all.json()) as { items: DocumentBody[] };
    expect(allBody.items).toHaveLength(2);

    const onlyA = await app.request('/v1/documents?collection_id=col_a');
    const onlyABody = (await onlyA.json()) as { items: DocumentBody[] };
    expect(onlyABody.items).toHaveLength(1);
    expect(onlyABody.items[0]?.collection_id).toBe('col_a');
  });

  it('5. GET /v1/documents/:id returns 200 on hit + 404 document_not_found on miss', async () => {
    await seedCollection('col_g');
    const queue = makeFakeQueue();
    const pool = await getPool();
    const app = createApp({ pool, queue });

    const created = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_g', name: 'g.txt', content: 'g' }),
    });
    const createdBody = (await created.json()) as DocumentBody;

    const hit = await app.request(`/v1/documents/${createdBody.id}`);
    expect(hit.status).toBe(200);

    const miss = await app.request('/v1/documents/doc_nonexistent_xxx');
    expect(miss.status).toBe(404);
    const missBody = (await miss.json()) as NotFoundBody;
    expect(missBody.error).toBe('document_not_found');
  });

  it('6. PATCH /v1/documents/:id metadata persists + 404 unknown', async () => {
    await seedCollection('col_p');
    const queue = makeFakeQueue();
    const pool = await getPool();
    const app = createApp({ pool, queue });

    const created = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_p', name: 'p.txt', content: 'p' }),
    });
    const createdBody = (await created.json()) as DocumentBody;

    const patched = await app.request(`/v1/documents/${createdBody.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metadata: { source: 'integration' } }),
    });
    expect(patched.status).toBe(200);

    // Raw SELECT confirms persisted (and EC-3 state machine accepted the
    // pending → pending no-op transition implicitly — metadata-only update).
    const rows = await pool.query<{ metadata: Record<string, unknown> }>(
      "SELECT metadata FROM documents WHERE id = $1",
      [createdBody.id],
    );
    expect(rows.rows[0]?.metadata).toMatchObject({ source: 'integration' });
    const read = await app.request(`/v1/documents/${createdBody.id}`);
    expect(((await read.json()) as { metadata: unknown }).metadata).toMatchObject({ source: 'integration', raw_content: 'p' });

    const miss = await app.request('/v1/documents/doc_nope', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ metadata: {} }),
    });
    expect(miss.status).toBe(404);
  });

  it('7. DELETE removes the document + 404 after', async () => {
    await seedCollection('col_d');
    const queue = makeFakeQueue();
    const pool = await getPool();
    const app = createApp({ pool, queue });

    const created = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_d', name: 'gone.txt', content: 'bye' }),
    });
    const createdBody = (await created.json()) as DocumentBody;

    const del = await app.request(`/v1/documents/${createdBody.id}`, {
      method: 'DELETE',
    });
    expect(del.status).toBe(204);

    const after = await app.request(`/v1/documents/${createdBody.id}`);
    expect(after.status).toBe(404);

    const count = await pool.query<{ count: string }>(
      "SELECT count(*) FROM documents WHERE id = $1",
      [createdBody.id],
    );
    expect(count.rows[0]?.count).toBe('0');
  });

  it('8. POST raw without queue returns 503 queue_unavailable', async () => {
    await seedCollection('col_noq');
    const pool = await getPool();
    const app = createApp({ pool }); // no queue

    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_noq', name: 'x.txt', content: 'x' }),
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('queue_unavailable');
  });

  // F-tests-5 fix: T5.1 scenario 2 (POST url with valid URL → fetched +
  // ingested + persisted to Postgres) was silently dropped from the
  // declared deferral set. The pre-existing tests covered raw ingest +
  // EC-2 race + listing + retrieval + PATCH + DELETE, but the url-path
  // 202 flow against real Postgres + injected fetcher was uncovered at
  // integration level. The createApp `documentsFetcher` option (F-arch-10
  // in batch 4) is the seam this test exercises.
  it('9. POST url with valid URL + injected fetcher inserts row with source_type=url', async () => {
    await seedCollection('col_url');
    const queue = makeFakeQueue();
    const pool = await getPool();
    const fetchedContent = '# Hello from injected fetcher\nThis is markdown.';
    const fetcher = vi.fn<(url: string) => Promise<string>>(
      async () => fetchedContent,
    );
    // Permissive DNS resolver — example.com resolves to a public IP in
    // production; the F-dom-1/F-dom-2 SSRF check runs against the IP
    // literal. Inject a resolver that always returns a known-public IP
    // so the test is deterministic + isolated from real DNS.
    const dnsResolver = {
      resolve4: async () => ['93.184.216.34'], // example.com canonical IP
      resolve6: async () => [],
    };
    const app = createApp({
      pool,
      queue,
      documentsFetcher: fetcher,
      documentsDnsResolver: dnsResolver,
    });

    const res = await app.request('/v1/documents/url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        collection_id: 'col_url',
        name: 'fetched.md',
        url: 'https://example.com/hello.md',
      }),
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as DocumentBody;
    expect(body.id).toMatch(/^doc_/);
    expect(body.source_type).toBe('url');
    expect(body.source_uri).toBe('https://example.com/hello.md');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith('https://example.com/hello.md');

    const rows = await pool.query(
      'SELECT id, source_type, source_uri, sha256_hash FROM documents WHERE id = $1',
      [body.id],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0]).toMatchObject({
      id: body.id,
      source_type: 'url',
      source_uri: 'https://example.com/hello.md',
    });
    expect(queue.send).toHaveBeenCalledOnce();
  });

  // Issue #117 — `documents.size_bytes` must be populated at ingest so the M7
  // scale endpoint (`aggregateScale` → `coalesce(sum(size_bytes),0)`) reports a
  // non-zero corpus size. Before the fix, `create()` left the column NULL and
  // `scale.corpus.size_bytes` was always 0. The byte length is the UTF-8 length
  // of the ingested content (multibyte-safe — asserted with a non-ASCII probe).
  it('10. POST raw persists size_bytes = UTF-8 byte length of content (issue #117)', async () => {
    await seedCollection('col_size');
    const queue = makeFakeQueue();
    const pool = await getPool();
    const app = createApp({ pool, queue });

    const content = 'size-bytes probe — multibyte: café ☕ résumé';
    const res = await app.request('/v1/documents/raw', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ collection_id: 'col_size', name: 'sized.txt', content }),
    });
    expect(res.status).toBe(202);
    const body = (await res.json()) as DocumentBody;

    // bigint column → pg returns it as a string; NULL means the ingest never wrote it.
    const rows = await pool.query<{ size_bytes: string | null }>(
      'SELECT size_bytes FROM documents WHERE id = $1',
      [body.id],
    );
    expect(rows.rows[0]?.size_bytes).not.toBeNull();
    expect(Number(rows.rows[0]?.size_bytes)).toBe(Buffer.byteLength(content, 'utf8'));
  });

  // F-arch-pass2-1 absorbed (re-review v1.5 HIGH): pending→failed direct
  // transition is now permitted by the state machine. Concrete consumer
  // is the worker.ts catch lane — when pending→processing entry update
  // throws (transient pg error), catch must transition to 'failed'
  // honestly. Before v1.5 this was REJECTED by canTransition and the
  // doc stayed stuck in 'pending'. This integration test against real
  // Postgres + PostgresDocumentsRepository pins the new edge end-to-end.
  it('F-arch-pass2-1 — pending → failed transition succeeds against real Postgres', async () => {
    const pool = await getPool();
    const repo = createPostgresDocumentsRepository(pool);
    // Seed a doc at status=pending via the real repository
    await pool.query("INSERT INTO collections (id, name) VALUES ('col_p2f', 'pending-to-failed')");
    const doc = await repo.create('default', {
      collection_id: 'col_p2f',
      name: 'entry-throw.txt',
      source_type: 'raw',
      sha256_hash: 'sha-p2f-test',
    });
    expect(doc.status).toBe('pending');

    // Transition pending → failed directly (the catch-lane semantic)
    const updated = await repo.update('default', doc.id, { status: 'failed' });
    expect(updated?.status).toBe('failed');

    // Confirm via raw SELECT against real Postgres
    const rows = await pool.query<{ status: string }>(
      'SELECT status FROM documents WHERE id = $1',
      [doc.id],
    );
    expect(rows.rows[0]?.status).toBe('failed');
  });

});
