/**
 * Unit tests for worker.ts (T4.1). Pure factories + injected fakes — no
 * real pg-boss connection, no real pipeline.ingest. Signal-trap testing
 * lives in T2.6 graceful-drain.test.ts; here we only assert the worker
 * passes drainables in the correct ORDER to setupGracefulDrain (mocking
 * the helper via the setupDrain injection seam).
 */
import type PgBoss from 'pg-boss';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import type { DrainLogger, SetupGracefulDrainOptions } from './server/lib/graceful-drain.js';
import type { CheckpointsRepository } from './server/store/checkpoints-store-pg.js';
import type { Document, DocumentsRepository } from './server/store/documents-store.js';
import { createIngestJobHandler, setupWorker } from './worker.js';

function makeDoc(overrides: Partial<Document> = {}): Document {
  return {
    id: 'doc_abc',
    collection_id: 'col_x',
    status: 'pending',
    name: 'sample.pdf',
    source_type: 'raw',
    source_uri: null,
    sha256_hash: 'h1',
    idempotency_key: null,
    metadata: {},
    created_at: '2026-06-06T00:00:00.000Z',
    updated_at: '2026-06-06T00:00:00.000Z',
    ...overrides,
  };
}

function makeRepos() {
  const docsRepo: DocumentsRepository = {
    create: vi.fn<DocumentsRepository['create']>(),
    get: vi.fn<DocumentsRepository['get']>(),
    list: vi.fn<DocumentsRepository['list']>(),
    update: vi.fn<DocumentsRepository['update']>(() => Promise.resolve(makeDoc())),
    delete: vi.fn<DocumentsRepository['delete']>(),
    checkContentHash: vi.fn<DocumentsRepository['checkContentHash']>(),
    checkIdempotencyKey: vi.fn<DocumentsRepository['checkIdempotencyKey']>(),
    deleteAtomic: vi.fn<DocumentsRepository['deleteAtomic']>(),
  };
  const checkpointsRepo: CheckpointsRepository = {
    writeCheckpoint: vi.fn<CheckpointsRepository['writeCheckpoint']>(() => Promise.resolve()),
    readCheckpoints: vi.fn<CheckpointsRepository['readCheckpoints']>(),
    listCompletedStages: vi.fn<CheckpointsRepository['listCompletedStages']>(),
  };
  return { docsRepo, checkpointsRepo };
}

function makeLogger(): DrainLogger {
  return {
    info: vi.fn<(obj: object, msg: string) => void>(),
    error: vi.fn<(obj: object, msg: string) => void>(),
  };
}

describe('setupWorker', () => {
  it('boots queue.start() + queue.work(INGEST_DOCUMENT, batchedHandler) — pg-boss v10 work() takes (name, handler); retryLimit lives on SEND options at T4.2', async () => {
    type BatchHandler = (jobs: { id: string; data: { doc_id: string } }[]) => Promise<unknown>;
    const start = vi.fn(async () => undefined);
    const work = vi.fn<(name: string, handler: BatchHandler) => Promise<string>>(
      async () => 'subscription-id',
    );
    const stop = vi.fn(async () => undefined);
    const queue = { start, work, stop } as unknown as PgBoss;
    const pool = { end: vi.fn() } as unknown as Pool;
    const singleHandler = vi.fn(async () => undefined);
    const setupDrain = vi.fn();

    await setupWorker({
      pool,
      queue,
      handler: singleHandler,
      logger: makeLogger(),
      setupDrain,
    });

    expect(start).toHaveBeenCalledOnce();
    expect(work).toHaveBeenCalledOnce();
    const [jobName, registered] = work.mock.calls[0]!;
    expect(jobName).toBe('ingest_document');
    // Verify batch adapter wraps single handler — invoking the registered
    // batch handler with a 2-job array calls singleHandler twice in order.
    await registered([
      { id: 'job-a', data: { doc_id: 'doc_1' } },
      { id: 'job-b', data: { doc_id: 'doc_2' } },
    ]);
    expect(singleHandler).toHaveBeenCalledTimes(2);
    expect(singleHandler).toHaveBeenNthCalledWith(1, { id: 'job-a', data: { doc_id: 'doc_1' } });
    expect(singleHandler).toHaveBeenNthCalledWith(2, { id: 'job-b', data: { doc_id: 'doc_2' } });
  });

  it('passes drainables to setupGracefulDrain in correct order [queue.stop, pool.end]', async () => {
    const queueStop = vi.fn(async () => undefined);
    const poolEnd = vi.fn(async () => undefined);
    const queue = {
      start: vi.fn(async () => undefined),
      work: vi.fn(async () => 'sub'),
      stop: queueStop,
    } as unknown as PgBoss;
    const pool = { end: poolEnd } as unknown as Pool;
    let captured: SetupGracefulDrainOptions | undefined;
    const setupDrain = vi.fn((opts: SetupGracefulDrainOptions) => {
      captured = opts;
    });

    await setupWorker({
      pool,
      queue,
      handler: vi.fn(),
      logger: makeLogger(),
      setupDrain,
    });

    expect(captured).toBeDefined();
    expect(captured?.drainables).toHaveLength(2);
    await captured?.drainables[0]?.();
    expect(queueStop).toHaveBeenCalledOnce();
    expect(poolEnd).not.toHaveBeenCalled();
    await captured?.drainables[1]?.();
    expect(poolEnd).toHaveBeenCalledOnce();
  });
});

describe('createIngestJobHandler', () => {
  it('aborts when initial doc status is "deleting" (EC-3) — no executeStage, no checkpoint write', async () => {
    const { docsRepo, checkpointsRepo } = makeRepos();
    (docsRepo.get as ReturnType<typeof vi.fn>).mockResolvedValue(makeDoc({ status: 'deleting' }));
    const executeStage = vi.fn(async () => ({ outputRef: null, ctx: {} }));
    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage,
      logger: makeLogger(),
    });

    await handler({ id: 'job1', data: { doc_id: 'doc_abc' } });

    expect(executeStage).not.toHaveBeenCalled();
    expect(checkpointsRepo.writeCheckpoint).not.toHaveBeenCalled();
    expect(docsRepo.update).not.toHaveBeenCalled();
  });

  it('propagates executeStage throw → handler throws (so pg-boss DLQs at retryLimit:0)', async () => {
    const { docsRepo, checkpointsRepo } = makeRepos();
    (docsRepo.get as ReturnType<typeof vi.fn>).mockResolvedValue(makeDoc({ status: 'pending' }));
    const boom = new Error('PipelineError: parse failed');
    const executeStage = vi.fn(async () => {
      throw boom;
    });
    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage,
      logger: makeLogger(),
    });

    await expect(
      handler({ id: 'job2', data: { doc_id: 'doc_abc' } }),
    ).rejects.toBe(boom);
  });

  // F-tests-9 absorbed: plan T4.1 TDD line 584 declared
  // `test_worker_handler_retries_parsing_stage_failures_once_only (EC-15)`.
  // EC-15's permissive clause "ONLY parsing-stage failures may use
  // retryLimit:1" cannot be expressed via pg-boss v10 SendOption
  // (whole-job semantics). The implementation defers retry-1 to backlog
  // `r4-api-parsing-retry-once-only`. Until then the generic
  // throw-propagation test above is the substitute. Surfaced here as
  // `it.todo` so vitest --reporter=verbose lists the deferral at test
  // discovery time.
  it.todo(
    'EC-15: parsing-stage retry-1 — deferred to backlog r4-api-parsing-retry-once-only',
  );

  it('progresses through 3 stages writing 3 checkpoints + final status:ready transition (happy path)', async () => {
    const { docsRepo, checkpointsRepo } = makeRepos();
    let status: 'pending' | 'processing' | 'ready' | 'failed' | 'deleting' = 'pending';
    vi.mocked(docsRepo.get).mockImplementation(() => Promise.resolve(makeDoc({ status })));
    vi.mocked(docsRepo.update).mockImplementation((_id, input) => {
      if (input.status !== undefined) status = input.status;
      return Promise.resolve(makeDoc({ status }));
    });
    const executeStage = vi.fn(async (stage: string) => ({
      outputRef: `s3://parsed/doc_abc/${stage}.json`,
      ctx: {},
    }));
    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage,
      logger: makeLogger(),
    });

    await handler({ id: 'job3', data: { doc_id: 'doc_abc' } });

    // Pending → processing transition first
    expect(docsRepo.update).toHaveBeenCalledWith('doc_abc', { status: 'processing' });
    // 3 stages executed
    expect(executeStage).toHaveBeenCalledTimes(3);
    expect(executeStage.mock.calls.map((c) => c[0])).toEqual(['parsing', 'embedding', 'storing']);
    // 3 checkpoints written
    expect(checkpointsRepo.writeCheckpoint).toHaveBeenCalledTimes(3);
    // Final: processing → ready
    expect(docsRepo.update).toHaveBeenLastCalledWith('doc_abc', { status: 'ready' });
  });
});
