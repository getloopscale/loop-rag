/**
 * v9-M3 T3.1 (EC-6) — a shed embeddings call must leave the document RECOVERABLE.
 *
 * Plan: `.claude/knowledge-base/plans/v9-m3-external-call-resilience-plan.md` § T3.1
 *
 * Why this is a separate, load-bearing case rather than one more provider test:
 * `INGEST_SEND_OPTIONS` pins `retryLimit: 0` (`server/queue/queue.ts`), so an ingest job
 * gets NO job-level retry. Every other guarded call site has a caller who can try again;
 * this one does not. That makes a transient provider brownout — exactly what the breaker
 * exists to ride out — capable of turning into a PERMANENT document failure. So the
 * assertion is not "it failed cleanly": it is "it failed into a state something can pick
 * up later", proven against the real state machine rather than by reading the code.
 *
 * The reconciler that would do the picking up is M6's scope (ADR D8). This asserts the
 * PRE-CONDITION for it, and nothing more.
 */
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

import { BreakerOpenError, type BreakerRegistry, type CircuitBreaker } from 'looprag-core/resilience';

import type { DrainLogger } from '../../../src/server/queue/graceful-drain.js';
import { createPostgresCheckpointsRepository } from '../../../src/server/store/checkpoints-store-pg.js';
import { createPostgresDocumentsRepository } from '../../../src/server/store/documents-store-pg.js';
import { canTransition } from '../../../src/server/ingest/ingest-state-machine.js';
import { buildDefaultStageExecutor } from '../../../src/worker-stage-executor.js';
import { createIngestJobHandler, type ExecuteStageFn } from '../../../src/worker.js';
import { getPool, setupCleanDb } from '../_helpers/db.js';
import { describeIntegration } from '../_helpers/env.js';

function silentLogger(): DrainLogger {
  return {
    info: vi.fn<(obj: object, msg: string) => void>(),
    error: vi.fn<(obj: object, msg: string) => void>(),
  };
}

/** A registry whose every circuit is already open — the brownout, deterministically. */
function alwaysOpenRegistry(): { registry: BreakerRegistry; keys: [string, string][] } {
  const keys: [string, string][] = [];
  const open: CircuitBreaker = {
    state: 'open',
    execute: <T>(): Promise<T> => Promise.reject(new BreakerOpenError('openai-embeddings', 'open')),
  };
  return {
    keys,
    registry: {
      for(provider: string, workspaceId: string): CircuitBreaker {
        keys.push([provider, workspaceId]);
        return open;
      },
    },
  };
}

describeIntegration('v9-M3 T3.1 EC-6 — a shed embeddings call leaves the document recoverable', () => {
  setupCleanDb({ beforeEach, afterAll });

  it('test_embedder_breaker_rejection_leaves_the_document_recoverable', async () => {
    const pool = await getPool();
    await pool.query('INSERT INTO collections (id, name) VALUES ($1, $2)', ['col_ec6', 'int-ec6']);
    await pool.query(
      `INSERT INTO documents (id, collection_id, status, current_step, name, source_type, source_uri, size_bytes, page_count, chunk_count, metadata, errors, sha256_hash, idempotency_key)
       VALUES ('doc_ec6', $1, 'pending', 'ingest', 'ec6.txt', 'raw', 'integration://ec6', 0, NULL, 0, $2, ARRAY[]::text[], 'sha-ec6', NULL)`,
      ['col_ec6', JSON.stringify({ raw_content: 'Atlantis sank. Poseidonia was its capital.' })],
    );

    const { registry, keys } = alwaysOpenRegistry();
    let rejection: unknown;
    const previousKey = process.env['OPENAI_API_KEY'];
    // The OpenAI branch of `selectEmbedder` needs the variable present at construction.
    // It is never used: the circuit sheds before any client is built, so no socket opens.
    process.env['OPENAI_API_KEY'] = 'sk-test-never-used';
    try {
      const executeStage: ExecuteStageFn = buildDefaultStageExecutor({
        pool,
        env: { ...process.env } as NodeJS.ProcessEnv,
        logger: silentLogger(),
        breakers: registry,
      });
      const handler = createIngestJobHandler({
        docsRepo: createPostgresDocumentsRepository(pool),
        checkpointsRepo: createPostgresCheckpointsRepository(pool),
        executeStage,
        logger: silentLogger(),
      });

      rejection = await handler({
        id: 'job_ec6',
        data: { doc_id: 'doc_ec6', workspace_id: 'default' },
      }).then(
        () => undefined,
        (e: unknown) => e,
      );
    } finally {
      if (previousKey === undefined) delete process.env['OPENAI_API_KEY'];
      else process.env['OPENAI_API_KEY'] = previousKey;
    }

    // The embeddings circuit WAS consulted from the ingest path — pillar (a) for the
    // worker composition root, observed rather than assumed.
    expect(keys.some(([provider]) => provider === 'openai-embeddings')).toBe(true);

    const row = await pool.query<{ status: string }>(
      'SELECT status FROM documents WHERE id = $1',
      ['doc_ec6'],
    );
    const status = row.rows[0]?.status;

    // NOT stuck mid-flight. A document left in `processing` has no owner and no
    // out-edge a retry could use — it would need manual surgery.
    expect(status).not.toBe('processing');
    expect(status).toBe('failed');

    // RECOVERABLE, asserted against the real state machine rather than by reading it:
    // `failed` keeps an out-edge to `processing` (retry, same content) and to `pending`
    // (re-ingest, replaced content). Either is a path a later retry or reconciler can
    // take. If a future change made `failed` terminal, this fails here — which is the
    // point, because `retryLimit: 0` means nothing else would notice.
    expect(canTransition('failed', 'processing')).toBe(true);
    expect(canTransition('failed', 'pending')).toBe(true);

    // And the failure that reaches the job runner is the TYPED breaker error, unwrapped
    // all the way from the embedder through the stage executor and the ingest handler.
    // An operator (or a future reconciler) must be able to tell "we declined to ask"
    // from "the provider broke" — they call for different reactions, and only one of
    // them is worth retrying soon (`error-handling.md § 2`).
    //
    // Note on where this is observable: the worker records the outcome as
    // `documents.status = 'failed'` and RE-THROWS, leaving the message to the job
    // runner's own failure record; it does not write `documents.errors`. That is
    // pre-existing behaviour, not something this milestone changed — so the assertion
    // is made on the re-thrown error, which is the channel that actually carries it.
    expect(rejection).toBeInstanceOf(BreakerOpenError);
    expect((rejection as BreakerOpenError).provider).toBe('openai-embeddings');
  });
});
