/**
 * T1.4 integration tests for `storeStage` — exercise ON CONFLICT
 * idempotency + EC-3 23503 graceful catch against real pgvector.
 *
 * Plan: r4-api-worker-pipeline-wiring v1.1 T1.4 + EC-3 + EC-8 absorbed
 * BLOCKER F-tests-2 / F-wire-4 / F-xval-4 — closes the gap left by the
 * unit-only test coverage.
 *
 * Gated by LOOPKNOWLEDGE_PG_URI (skipped otherwise via describeIntegration).
 */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { makeId } from '../../../src/contract/_shared/id.js';
import { storeStage } from '../../../src/domain/pipeline/stages/store-stage.js';
import type { EmbeddedDoc } from '../../../src/domain/pipeline/stages/types.js';
import type { ChunkedFragment } from '../../../src/domain/chunkers/types.js';

import { describeIntegration } from '../_helpers/env.js';
import { ensureHnswIndex, getPool, setupCleanDb } from '../_helpers/db.js';
import { makeCollectionRow } from '../_helpers/factories.js';

const DIM = 1536;

async function seedCollection(pool: import('pg').Pool): Promise<string> {
  const collection = makeCollectionRow();
  const id = collection['id'] as string;
  await pool.query(
    `INSERT INTO collections (id, name, description, is_default, context_aware, metadata_schema, pages_hosted_limit_monthly, pages_processed_limit_monthly, pages_hosted_limit_max, pages_processed_limit_max, limit_exceeded_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      collection['id'],
      collection['name'],
      collection['description'],
      collection['is_default'],
      collection['context_aware'],
      collection['metadata_schema'],
      collection['pages_hosted_limit_monthly'],
      collection['pages_processed_limit_monthly'],
      collection['pages_hosted_limit_max'],
      collection['pages_processed_limit_max'],
      collection['limit_exceeded_at'],
    ],
  );
  return id;
}

async function seedDocument(
  pool: import('pg').Pool,
  collectionId: string,
): Promise<string> {
  const docId = makeId('doc');
  await pool.query(
    `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors)
     VALUES ($1, $2, 'processing', 'storing', 'store-stage-int.txt', 'raw', 'inline://store-stage-int', 0, NULL, 0, '{}', ARRAY[]::text[])`,
    [docId, collectionId],
  );
  return docId;
}

function makeFragments(n: number, sourceUri: string): ChunkedFragment[] {
  return Array.from({ length: n }, (_, i) => ({
    text: `fragment-${i}-${sourceUri}`,
    meta: { sourceUri, chunkIndex: i },
    tokenCount: i + 1,
  }));
}

function makeEmbedded(fragments: ChunkedFragment[]): EmbeddedDoc {
  return {
    fragments,
    vectors: fragments.map(() => Array.from({ length: DIM }, () => 0.001)),
    provider: 'stub',
    model: 'stub-integration',
  };
}

describeIntegration('storeStage integration (T1.4 + EC-3 + EC-8)', () => {
  setupCleanDb({ beforeEach, afterAll });

  beforeAll(async () => {
    const pool = await getPool();
    await ensureHnswIndex(pool);
  });

  it('re-running storeStage with same input produces NO duplicate chunks', async () => {
    const pool = await getPool();
    const collectionId = await seedCollection(pool);
    const docId = await seedDocument(pool, collectionId);
    const embedded = makeEmbedded(makeFragments(5, 'inline://ss-1'));

    await storeStage({ pool }, embedded, { doc_id: docId, collection_id: collectionId });
    await storeStage({ pool }, embedded, { doc_id: docId, collection_id: collectionId });

    const countResult = await pool.query<{ count: string }>(
      'SELECT count(*) FROM chunks WHERE document_id = $1',
      [docId],
    );
    expect(Number(countResult.rows[0]?.count ?? -1)).toBe(5);
  });

  it('re-running storeStage with same input produces NO duplicate embeddings', async () => {
    const pool = await getPool();
    const collectionId = await seedCollection(pool);
    const docId = await seedDocument(pool, collectionId);
    const embedded = makeEmbedded(makeFragments(3, 'inline://ss-2'));

    await storeStage({ pool }, embedded, { doc_id: docId, collection_id: collectionId });
    await storeStage({ pool }, embedded, { doc_id: docId, collection_id: collectionId });

    const countResult = await pool.query<{ count: string }>(
      `SELECT count(*) FROM embeddings e
       JOIN chunks c ON c.id = e.chunk_id
       WHERE c.document_id = $1`,
      [docId],
    );
    expect(Number(countResult.rows[0]?.count ?? -1)).toBe(3);
  });

  it('EC-8 — first run + second run RETURNING id arrays are byte-equal after sort (idempotent IDs)', async () => {
    const pool = await getPool();
    const collectionId = await seedCollection(pool);
    const docId = await seedDocument(pool, collectionId);
    const embedded = makeEmbedded(makeFragments(4, 'inline://ss-3'));

    await storeStage({ pool }, embedded, { doc_id: docId, collection_id: collectionId });
    const firstIds = await pool.query<{ id: string }>(
      'SELECT id FROM chunks WHERE document_id = $1 ORDER BY index ASC',
      [docId],
    );

    await storeStage({ pool }, embedded, { doc_id: docId, collection_id: collectionId });
    const secondIds = await pool.query<{ id: string }>(
      'SELECT id FROM chunks WHERE document_id = $1 ORDER BY index ASC',
      [docId],
    );

    // ON CONFLICT (document_id, index) DO UPDATE RETURNING id should
    // return the SAME chunk_ids whether new or existing.
    expect(secondIds.rows.map((r) => r.id)).toEqual(firstIds.rows.map((r) => r.id));
  });

  it('EC-3 — when documents row is DELETE-d before storeStage runs, returns {aborted: true} (no throw)', async () => {
    const pool = await getPool();
    const collectionId = await seedCollection(pool);
    const docId = await seedDocument(pool, collectionId);
    // Simulate the race: DELETE the doc row BEFORE storeStage runs.
    await pool.query('DELETE FROM documents WHERE id = $1', [docId]);
    const embedded = makeEmbedded(makeFragments(2, 'inline://ss-4'));

    const result = await storeStage(
      { pool },
      embedded,
      { doc_id: docId, collection_id: collectionId },
    );

    expect(result.aborted).toBe(true);
    expect(result.chunk_count).toBe(0);

    // No orphan chunks should exist for the cancelled doc.
    const orphanCount = await pool.query<{ count: string }>(
      'SELECT count(*) FROM chunks WHERE document_id = $1',
      [docId],
    );
    expect(Number(orphanCount.rows[0]?.count ?? -1)).toBe(0);
  });
});
