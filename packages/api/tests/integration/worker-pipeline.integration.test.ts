/**
 * T5.1 happy-path integration test for the wired worker pipeline +
 * EC-3 pre-handler skip lane.
 *
 * Plan: r4-api-worker-pipeline-wiring v1.2
 *
 * Asserts the full lib-stage composition works end-to-end against real
 * pgvector + stub embedder:
 *   - documents.status transitions pending → processing → ready
 *   - chunks rows materialized under doc_id
 *   - embeddings rows materialized under chunk_id
 *
 * EC-3 pre-handler skip — when the doc arrives already with
 * status='deleting', the handler short-circuits before executing stages.
 *
 * Note: the T5.2 mid-stage abort + setInterval(500) poll + signal-
 * propagation chain (slow embedder + mid-flight DELETE) lives in
 * worker-pipeline-abort.integration.test.ts — F-tests-3 absorption
 * (review HIGH) renamed the test below to honestly reflect the early
 * return lane it actually exercises.
 *
 * Gated by LOOPRAG_PG_URI (skipped otherwise via describeIntegration).
 */
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import {
  createIngestJobHandler,
  type ExecuteStageFn,
} from '../../src/worker.js';
import { buildDefaultStageExecutor } from '../../src/worker-stage-executor.js';
import type { DrainLogger } from '../../src/server/queue/graceful-drain.js';
import { createPostgresCheckpointsRepository } from '../../src/server/store/checkpoints-store-pg.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';
import type { DocumentsRepository } from '../../src/server/store/documents-store.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

function silentLogger(): DrainLogger {
  return {
    info: vi.fn<(obj: object, msg: string) => void>(),
    error: vi.fn<(obj: object, msg: string) => void>(),
  };
}

async function seedCollection(id: string): Promise<void> {
  const pool = await getPool();
  await pool.query("INSERT INTO collections (id, name) VALUES ($1, $2)", [
    id,
    `int-${id}`,
  ]);
}

async function seedDocument(
  id: string,
  collection_id: string,
  docsRepo: DocumentsRepository,
): Promise<void> {
  await docsRepo.create('default', {
    collection_id,
    name: 'integration.txt',
    source_type: 'raw',
    sha256_hash: `sha-${id}`,
    idempotency_key: null,
    metadata: {},
  });
  // create() generates its own ID — for the test we need a specific id.
  // Workaround: do a direct INSERT instead.
}

describeIntegration('worker pipeline integration (T5.1 happy-path + EC-3 pre-handler skip)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('T5.1 — full worker pipeline produces chunks + embeddings under the supplied doc_id', async () => {
    const pool = await getPool();
    await seedCollection('col_wp1');

    // Pre-INSERT documents row (api handler responsibility per Q7).
    // Persist raw_content in metadata so worker's parseStage can read it.
    const sampleContent =
      'Atlantis is a fictional island civilization. The capital is Poseidonia. It sank thousands of years ago.';
    await pool.query(
      `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors, sha256_hash, idempotency_key)
       VALUES ('doc_wp1', $1, 'pending', 'ingest', 'integration.txt', 'raw', 'integration://wp1', 0, NULL, 0, $2, ARRAY[]::text[], 'sha-wp1', NULL)`,
      ['col_wp1', JSON.stringify({ raw_content: sampleContent })],
    );

    const docsRepo = createPostgresDocumentsRepository(pool);
    const checkpointsRepo = createPostgresCheckpointsRepository(pool);

    const executeStage: ExecuteStageFn = buildDefaultStageExecutor({
      pool,
      env: { ...process.env, OPENAI_API_KEY: undefined } as NodeJS.ProcessEnv,
      logger: silentLogger(),
    });

    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage,
      logger: silentLogger(),
    });

    await handler({ id: 'job_wp1', data: { doc_id: 'doc_wp1', workspace_id: 'default' } });

    // T5.1 assertions
    const docRow = await pool.query<{ status: string }>(
      `SELECT status FROM documents WHERE id = $1`,
      ['doc_wp1'],
    );
    expect(docRow.rows[0]?.status).toBe('ready');

    const chunkCount = await pool.query<{ count: string }>(
      `SELECT count(*) FROM chunks WHERE document_id = $1`,
      ['doc_wp1'],
    );
    expect(Number(chunkCount.rows[0]?.count ?? 0)).toBeGreaterThan(0);

    const embedCount = await pool.query<{ count: string }>(
      `SELECT count(*) FROM embeddings e
       JOIN chunks c ON c.id = e.chunk_id
       WHERE c.document_id = $1`,
      ['doc_wp1'],
    );
    expect(Number(embedCount.rows[0]?.count ?? 0)).toBeGreaterThan(0);
  });

  it('makes the marker of an empty wiki folder ready, with no passages', async () => {
    const pool = await getPool();
    await seedCollection('col_marker');
    await pool.query(
      `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors, sha256_hash, idempotency_key)
       VALUES ('doc_marker', 'col_marker', 'pending', 'ingest', 'api/.keep', 'wiki', NULL, 0, NULL, 0, $1, ARRAY[]::text[], 'sha-marker', NULL)`,
      [JSON.stringify({ raw_content: 'Folder marker for api' })],
    );
    const handler = createIngestJobHandler({
      docsRepo: createPostgresDocumentsRepository(pool),
      checkpointsRepo: createPostgresCheckpointsRepository(pool),
      executeStage: buildDefaultStageExecutor({
        pool,
        env: { ...process.env, OPENAI_API_KEY: undefined } as NodeJS.ProcessEnv,
        logger: silentLogger(),
      }),
      logger: silentLogger(),
    });
    await handler({ id: 'job_marker', data: { doc_id: 'doc_marker', workspace_id: 'default' } });

    const row = await pool.query<{ status: string; passages: string }>(
      `SELECT status, (SELECT count(*) FROM chunks WHERE document_id = d.id) AS passages FROM documents d WHERE id = 'doc_marker'`,
    );
    expect(row.rows[0]).toEqual({ status: 'ready', passages: '0' });
  });

  // ROADMAP-v2 M0 (wiring proof) — the REAL production worker (buildDefaultStageExecutor,
  // TXT loader) tags chunks with the document's modality when the upload persisted
  // metadata.content_type (as the multipart handler now does for an image upload).
  it('M0 — worker applies document metadata.content_type to chunks (image upload lands image)', async () => {
    const pool = await getPool();
    await seedCollection('col_wpm');
    const sampleContent = 'Scanned invoice text extracted from an uploaded PNG. Total 42.';
    // The multipart handler stores { raw_content, content_type } — mirror it here.
    await pool.query(
      `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors, sha256_hash, idempotency_key)
       VALUES ('doc_wpm', $1, 'pending', 'ingest', 'scan.png', 'raw', 'integration://wpm', 0, NULL, 0, $2, ARRAY[]::text[], 'sha-wpm', NULL)`,
      ['col_wpm', JSON.stringify({ raw_content: sampleContent, content_type: 'image' })],
    );

    const handler = createIngestJobHandler({
      docsRepo: createPostgresDocumentsRepository(pool),
      checkpointsRepo: createPostgresCheckpointsRepository(pool),
      executeStage: buildDefaultStageExecutor({
        pool,
        env: { ...process.env, OPENAI_API_KEY: undefined } as NodeJS.ProcessEnv,
        logger: silentLogger(),
      }),
      logger: silentLogger(),
    });
    await handler({ id: 'job_wpm', data: { doc_id: 'doc_wpm', workspace_id: 'default' } });

    const rows = await pool.query<{ content_type: string }>(
      `SELECT content_type FROM chunks WHERE document_id = $1`,
      ['doc_wpm'],
    );
    expect(rows.rows.length).toBeGreaterThan(0);
    for (const r of rows.rows) expect(r.content_type).toBe('image');

    // Control: a plain doc (no content_type in metadata) defaults to 'text'.
    await pool.query(
      `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors, sha256_hash, idempotency_key)
       VALUES ('doc_wpt', $1, 'pending', 'ingest', 'note.txt', 'raw', 'integration://wpt', 0, NULL, 0, $2, ARRAY[]::text[], 'sha-wpt', NULL)`,
      ['col_wpm', JSON.stringify({ raw_content: 'plain text note about trade.' })],
    );
    await handler({ id: 'job_wpt', data: { doc_id: 'doc_wpt', workspace_id: 'default' } });
    const plain = await pool.query<{ content_type: string }>(
      `SELECT content_type FROM chunks WHERE document_id = 'doc_wpt'`,
    );
    expect(plain.rows.length).toBeGreaterThan(0);
    for (const r of plain.rows) expect(r.content_type).toBe('text');
  });

  // ROADMAP-v2 M0 (re-verify fix) — re-ingesting an image doc as text resets the
  // modality: the worker re-tags the (ON CONFLICT) chunks 'text', not stale 'image'.
  it('M0 — re-ingest with a reset content_type re-tags chunks (image → text)', async () => {
    const pool = await getPool();
    await seedCollection('col_wpr');
    const handler = createIngestJobHandler({
      docsRepo: createPostgresDocumentsRepository(pool),
      checkpointsRepo: createPostgresCheckpointsRepository(pool),
      executeStage: buildDefaultStageExecutor({
        pool,
        env: { ...process.env, OPENAI_API_KEY: undefined } as NodeJS.ProcessEnv,
        logger: silentLogger(),
      }),
      logger: silentLogger(),
    });
    // 1) first ingest as image
    await pool.query(
      `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors, sha256_hash, idempotency_key)
       VALUES ('doc_wpr', $1, 'pending', 'ingest', 'scan.png', 'raw', 'integration://wpr', 0, NULL, 0, $2, ARRAY[]::text[], 'sha-wpr', NULL)`,
      ['col_wpr', JSON.stringify({ raw_content: 'first content as an image scan', content_type: 'image' })],
    );
    await handler({ id: 'job_wpr1', data: { doc_id: 'doc_wpr', workspace_id: 'default' } });
    const img = await pool.query<{ content_type: string }>(
      `SELECT DISTINCT content_type FROM chunks WHERE document_id = 'doc_wpr'`,
    );
    expect(img.rows.map((r) => r.content_type)).toEqual(['image']);

    // 2) re-ingest as text (the handler's reingestMetadata now resets content_type='text')
    await pool.query(
      `UPDATE documents SET status='pending', current_step='ingest', metadata = $1 WHERE id = 'doc_wpr'`,
      [JSON.stringify({ raw_content: 'replacement plain text body', content_type: 'text' })],
    );
    await handler({ id: 'job_wpr2', data: { doc_id: 'doc_wpr', workspace_id: 'default' } });
    const txt = await pool.query<{ content_type: string }>(
      `SELECT DISTINCT content_type FROM chunks WHERE document_id = 'doc_wpr'`,
    );
    expect(txt.rows.map((r) => r.content_type)).toEqual(['text']);
  });

  it('EC-3 pre-handler skip — when doc is already status="deleting" at entry, handler returns without executing stages', async () => {
    // F-tests-3 absorbed (review HIGH): renamed to honestly reflect what
    // this test exercises. The T5.2 mid-stage abort + setInterval(500)
    // poll lifecycle lives in
    // packages/api/tests/integration/worker-pipeline-abort.integration.test.ts
    // (created in the BLOCKER absorption batch). This test pins the
    // OTHER lane — pre-handler status check short-circuits when the doc
    // arrived already cancelled before the worker even started stages.
    const pool = await getPool();
    await seedCollection('col_wp2');
    await pool.query(
      `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors, sha256_hash, idempotency_key)
       VALUES ('doc_wp2', $1, 'deleting', 'ingest', 'integration.txt', 'raw', 'integration://wp2', 0, NULL, 0, '{}', ARRAY[]::text[], 'sha-wp2', NULL)`,
      ['col_wp2'],
    );

    const docsRepo = createPostgresDocumentsRepository(pool);
    const checkpointsRepo = createPostgresCheckpointsRepository(pool);

    const executeStage: ExecuteStageFn = buildDefaultStageExecutor({
      pool,
      env: { ...process.env, OPENAI_API_KEY: undefined } as NodeJS.ProcessEnv,
      logger: silentLogger(),
    });

    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage,
      logger: silentLogger(),
    });

    await handler({ id: 'job_wp2', data: { doc_id: 'doc_wp2', workspace_id: 'default' } });

    // doc was in 'deleting' so worker aborted before executing stages —
    // no chunks should have been created.
    const chunkCount = await pool.query<{ count: string }>(
      `SELECT count(*) FROM chunks WHERE document_id = $1`,
      ['doc_wp2'],
    );
    expect(Number(chunkCount.rows[0]?.count ?? 0)).toBe(0);
  });
});

// Silence the unused-import linter for the seedDocument helper (kept for
// future scenarios that exercise the create-via-repo path).
void seedDocument;
