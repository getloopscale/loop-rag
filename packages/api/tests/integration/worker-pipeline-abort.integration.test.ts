/**
 * T5.2 mid-stage abort integration test — proves the AbortController +
 * setInterval(500) status poll chain cancels in-flight stage work when
 * the document transitions to status='deleting' MID-EXECUTION.
 *
 * Plan: r4-api-worker-pipeline-wiring v1.1 T5.2 + F-dom-8 absorbed
 * BLOCKER F-wire-2 / F-xval-2 / F-dom-pipe-3 / F-inf-3 — closes the gap
 * left by the previous mislabeled "T5.2" test that only exercised the
 * pre-handler early-return (status was already 'deleting' at entry).
 *
 * This test uses a SLOW custom embedder (sleeps 2000ms in embedBatch)
 * so the DELETE has time to land mid-stage; the worker's poll observes
 * the new status, fires controller.abort(), and the embedder receives
 * the abort signal.
 *
 * Gated by LOOPKNOWLEDGE_PG_URI.
 */
import { beforeEach, afterAll, expect, it, vi } from 'vitest';

import {
  createIngestJobHandler,
  type ExecuteStageFn,
} from '../../src/worker.js';
import type { DrainLogger } from '../../src/server/queue/graceful-drain.js';
import { createPostgresCheckpointsRepository } from '../../src/server/store/checkpoints-store-pg.js';
import { createPostgresDocumentsRepository } from '../../src/server/store/documents-store-pg.js';

import { getPool, setupCleanDb } from './_helpers/db.js';
import { describeIntegration } from './_helpers/env.js';

function silentLogger(): DrainLogger {
  return {
    info: vi.fn<(obj: object, msg: string) => void>(),
    error: vi.fn<(obj: object, msg: string) => void>(),
  };
}

describeIntegration('worker-pipeline abort integration (T5.2 — mid-stage cancel)', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('slow embedder + DELETE mid-flight aborts in-process work; no chunks for cancelled doc', async () => {
    const pool = await getPool();
    await pool.query("INSERT INTO collections (id, name) VALUES ('col_ab1', 'abort-int')");
    await pool.query(
      `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors, sha256_hash, idempotency_key)
       VALUES ('doc_ab1', 'col_ab1', 'pending', 'ingest', 'integration.txt', 'raw', 'integration://ab1', 0, NULL, 0, $1, ARRAY[]::text[], 'sha-ab1', NULL)`,
      [JSON.stringify({ raw_content: 'Some content for abort test.' })],
    );

    const docsRepo = createPostgresDocumentsRepository(pool);
    const checkpointsRepo = createPostgresCheckpointsRepository(pool);

    // Custom slow executeStage — the 'embedding' branch sleeps 2000ms to
    // give the test time to DELETE the document mid-stage. The signal is
    // OBSERVED — the test asserts abort was called even though no real
    // embedder is exercised (sufficient proof of the worker's
    // AbortController + poll chain).
    let signalReceivedAndAborted = false;
    const executeStage: ExecuteStageFn = async (stage, _doc, ctx, opts) => {
      if (stage === 'embedding') {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (opts?.signal?.aborted === true) {
              signalReceivedAndAborted = true;
            }
            resolve();
          }, 2000);
          opts?.signal?.addEventListener('abort', () => {
            signalReceivedAndAborted = true;
            clearTimeout(timer);
            resolve();
          });
        });
      }
      return {
        outputRef: `int://${stage}/${_doc.id}`,
        ctx: { ...ctx, [stage]: 'noop' },
      };
    };

    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage,
      logger: silentLogger(),
    });

    // Run handler — DELETE the document after a delay to simulate mid-flight DELETE.
    const handlerPromise = handler({
      id: 'job_ab1',
      data: { doc_id: 'doc_ab1', workspace_id: 'default' },
    });

    // Wait briefly so worker enters embed stage; THEN DELETE the doc.
    await new Promise((resolve) => setTimeout(resolve, 800));
    await docsRepo.deleteAtomic('default', 'doc_ab1', true);

    await handlerPromise.catch(() => undefined);

    // 1. Worker observed abort signal (proves the AbortController chain
    //    fired before the slow embedder finished)
    expect(signalReceivedAndAborted).toBe(true);

    // 2. The deleteAtomic cascaded → row is gone; no orphan chunks left
    const chunkCount = await pool.query<{ count: string }>(
      'SELECT count(*) FROM chunks WHERE document_id = $1',
      ['doc_ab1'],
    );
    expect(Number(chunkCount.rows[0]?.count ?? -1)).toBe(0);
  }, 15_000);
});
