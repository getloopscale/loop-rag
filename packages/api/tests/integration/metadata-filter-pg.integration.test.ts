/** A search can be limited by the metadata that a client gave to its documents, as the API says. */
import { createStubEmbedder } from 'looprag-core/embedders';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { createPostgresCheckpointsRepository } from '../../src/server/store/checkpoints-store-pg.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';
import { buildDefaultStageExecutor } from '../../src/worker-stage-executor.js';
import { createIngestJobHandler } from '../../src/worker.js';

import { createTestApp as createApp } from './_helpers/auth.js';
import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

const logger = { info: vi.fn<(obj: object, msg: string) => void>(), error: vi.fn<(obj: object, msg: string) => void>() };

describeIntegration('search by the metadata of a document', () => {
  setupCleanDb({ beforeEach, afterAll });

  async function indexed(): Promise<ReturnType<typeof createApp>> {
    const pool = await getPool();
    await pool.query(`INSERT INTO collections (id, name) VALUES ('col_fields', 'fields')`);
    const handler = createIngestJobHandler({
      docsRepo: createPostgresDocumentsRepository(pool),
      checkpointsRepo: createPostgresCheckpointsRepository(pool),
      executeStage: buildDefaultStageExecutor({
        pool,
        env: { ...process.env, OPENAI_API_KEY: undefined } as NodeJS.ProcessEnv,
        logger,
      }),
      logger,
    });
    const documents = [
      { id: 'doc_lisbon', metadata: { office: 'lisbon', year: 2026, tags: ['travel', 'cost'], source_modified_at: '2026-12-29T14:00:00.000Z' } },
      { id: 'doc_porto', metadata: { office: 'porto', year: 2024, tags: ['travel'], source_modified_at: 'last week' } },
      { id: 'doc_plain', metadata: {} },
    ];
    for (const { id, metadata } of documents) {
      await pool.query(
        `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, size_bytes, chunk_count, metadata, errors, sha256_hash)
         VALUES ($1, 'col_fields', 'pending', 'ingest', $1, 'raw', 0, 0, $2, ARRAY[]::text[], $1)`,
        [id, JSON.stringify({ ...metadata, raw_content: `Travel budget of ${id}.` })],
      );
      await handler({ id: `job_${id}`, data: { doc_id: id, workspace_id: 'default' } });
    }
    return createApp({ pool, embedder: createStubEmbedder({ dimensions: 1536 }) });
  }

  async function found(app: ReturnType<typeof createApp>, strategy: string, filter: object): Promise<string[]> {
    const response = await app.request('/v1/retrievals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'travel budget', strategy, top_k: 10, collection_id: 'col_fields', filter }),
    });
    expect(response.status).toBe(200);
    const { results } = (await response.json()) as { results: { document_id: string }[] };
    return [...new Set(results.map((result) => result.document_id))].sort();
  }

  it.each(['vector', 'keyword', 'hybrid'])('limits a %s search', async (strategy) => {
    const app = await indexed();

    expect(await found(app, strategy, { office: 'lisbon' })).toEqual(['doc_lisbon']);
    expect(await found(app, strategy, { year: { $gte: 2025 } })).toEqual(['doc_lisbon']);
    // The same moment in another time zone, a day, and a field with a text that is no date.
    expect(await found(app, strategy, { source_modified_at: { $gte: '2026-12-29T11:00:00-03:00' } })).toEqual(['doc_lisbon']);
    expect(await found(app, strategy, { source_modified_at: { $gt: '2026-12-29T14:00:00Z' } })).toEqual([]);
    expect(await found(app, strategy, { source_modified_at: { $gte: '2026-12-29', $lt: '2026-12-30' } })).toEqual(['doc_lisbon']);
    expect(await found(app, strategy, { office: { $in: ['porto', 'madrid'] } })).toEqual(['doc_porto']);
    expect(await found(app, strategy, { tags: { $contains: 'cost' } })).toEqual(['doc_lisbon']);
    expect(await found(app, strategy, { office: { $ne: 'lisbon' } })).toEqual(['doc_plain', 'doc_porto']);
    expect(await found(app, strategy, { $not: { office: 'lisbon' } })).toEqual(['doc_plain', 'doc_porto']);
  });

  it('follows a change of the metadata without a new index of the document', async () => {
    const app = await indexed();
    const pool = await getPool();
    await pool.query(`UPDATE documents SET metadata = metadata || '{"office":"madrid"}' WHERE id = 'doc_porto'`);

    expect(await found(app, 'vector', { office: 'madrid' })).toEqual(['doc_porto']);
    expect(await found(app, 'vector', { office: 'porto' })).toEqual([]);
  });
});
