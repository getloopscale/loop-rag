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

import type { DrainLogger, SetupGracefulDrainOptions } from './server/queue/graceful-drain.js';
import type { CheckpointsRepository } from './server/store/checkpoints-store.js';
import type { Document, DocumentsRepository } from './server/store/documents-store.js';
import {
  createIngestJobHandler,
  setupWorker,
  type ExecuteStageFn,
} from './worker.js';

function makeDoc(overrides: Partial<Document> = {}): Document {
  return {
    id: 'doc_abc',
    workspace_id: 'default',
    collection_id: 'col_x',
    status: 'pending',
    name: 'sample.pdf',
    source_type: 'raw',
    source_uri: null,
    sha256_hash: 'h1',
    idempotency_key: null,
    external_id: null,
    version: 1,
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
    listPage: vi.fn<DocumentsRepository['listPage']>(),
    count: vi.fn<DocumentsRepository['count']>(),
    update: vi.fn<DocumentsRepository['update']>(() => Promise.resolve(makeDoc())),
    updateIfUnchanged: vi.fn<DocumentsRepository['updateIfUnchanged']>(() =>
      Promise.resolve({ outcome: 'updated', document: makeDoc() }),
    ),
    delete: vi.fn<DocumentsRepository['delete']>(),
    checkContentHash: vi.fn<DocumentsRepository['checkContentHash']>(),
    checkIdempotencyKey: vi.fn<DocumentsRepository['checkIdempotencyKey']>(),
    deleteAtomic: vi.fn<DocumentsRepository['deleteAtomic']>(),
    hasLiveJob: vi.fn<DocumentsRepository['hasLiveJob']>(),
    checkExternalId: vi.fn<DocumentsRepository['checkExternalId']>(),
    describe: vi.fn<DocumentsRepository['describe']>(),
    updateWithVersionBump: vi.fn<DocumentsRepository['updateWithVersionBump']>(),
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
    type BatchHandler = (jobs: { id: string; data: { doc_id: string; workspace_id: string } }[]) => Promise<unknown>;
    const start = vi.fn(async () => undefined);
    // ROADMAP-v8 M4: work() now takes (name, { batchSize }, handler) — the batchSize WorkOption.
    const work = vi.fn<(name: string, opts: { batchSize: number }, handler: BatchHandler) => Promise<string>>(
      async () => 'subscription-id',
    );
    const stop = vi.fn(async () => undefined);
    const queue = { start, createQueue: vi.fn(async () => undefined), work, stop } as unknown as PgBoss;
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
    // The scans have a loop of their own, so that they hold nobody back (#540).
    expect(work.mock.calls.map(([name]) => name)).toEqual(['ingest_document', 'ingest_scan']);
    const [jobName, opts, registered] = work.mock.calls[0]!;
    expect(jobName).toBe('ingest_document');
    expect(opts).toEqual({ batchSize: 1, pollingIntervalSeconds: 0.5 }); // default sequential batchSize
    // Verify batch adapter wraps single handler — invoking the registered
    // batch handler with a 2-job array calls singleHandler twice in order.
    await registered([
      { id: 'job-a', data: { doc_id: 'doc_1', workspace_id: 'default' } },
      { id: 'job-b', data: { doc_id: 'doc_2', workspace_id: 'default' } },
    ]);
    expect(singleHandler).toHaveBeenCalledTimes(2);
    expect(singleHandler).toHaveBeenNthCalledWith(1, { id: 'job-a', data: { doc_id: 'doc_1', workspace_id: 'default' } });
    expect(singleHandler).toHaveBeenNthCalledWith(2, { id: 'job-b', data: { doc_id: 'doc_2', workspace_id: 'default' } });
  });

  it('test_concurrent_jobs_have_isolated_usage_sinks', async () => {
    // ROADMAP-v8 M4 — with a handlerFactory + batchSize>1, each job gets a FRESH handler (its own
    // extraction usage sink). Two concurrent jobs must write into DISTINCT sinks (no cross-write).
    type BatchHandler = (jobs: { id: string; data: { doc_id: string; workspace_id: string } }[]) => Promise<unknown>;
    const work = vi.fn<(name: string, opts: { batchSize: number }, handler: BatchHandler) => Promise<string>>(
      async () => 'sub',
    );
    const queue = { start: vi.fn(async () => undefined), createQueue: vi.fn(async () => undefined), work, stop: vi.fn(async () => undefined) } as unknown as PgBoss;
    const sinks: { total: number }[] = [];
    const handlerFactory = (): ((job: { id: string; data: { doc_id: string; workspace_id: string } }) => Promise<void>) => {
      const sink = { total: 0 }; // PER JOB
      sinks.push(sink);
      return async (job) => {
        sink.total = job.data.doc_id === 'doc_1' ? 111 : 222; // each job writes into ITS OWN sink
      };
    };

    await setupWorker({
      pool: { end: vi.fn() } as unknown as Pool,
      queue,
      handler: vi.fn(),
      handlerFactory,
      batchSize: 2,
      logger: makeLogger(),
      setupDrain: vi.fn(),
    });

    const [, opts, registered] = work.mock.calls[0]!;
    expect(opts).toEqual({ batchSize: 2, pollingIntervalSeconds: 0.5 });
    await registered([
      { id: 'job-a', data: { doc_id: 'doc_1', workspace_id: 'default' } },
      { id: 'job-b', data: { doc_id: 'doc_2', workspace_id: 'default' } },
    ]);
    // Isolation proof: a fresh sink per job, and each holds ONLY its own job's value (no lost-update).
    expect(sinks).toHaveLength(2);
    expect(sinks[0]!.total).toBe(111);
    expect(sinks[1]!.total).toBe(222);
  });

  it('test_all_handlers_run_before_the_batch_surfaces_an_aggregate_error', async () => {
    // ROADMAP-v8 M4 (EC-1, corrected per review CONC-M4-01) — pg-boss v10 fails a batch ALL-OR-NOTHING,
    // so `allSettled` isolates EXECUTION, not pg-boss retry: every job's handler RUNS to completion (its
    // doc-status side effects persist) even when a sibling throws, and the batch then surfaces an
    // AggregateError of the failures. This asserts the execution-isolation half (the healthy sibling ran).
    type BatchHandler = (jobs: { id: string; data: { doc_id: string; workspace_id: string } }[]) => Promise<unknown>;
    const work = vi.fn<(name: string, opts: { batchSize: number }, handler: BatchHandler) => Promise<string>>(
      async () => 'sub',
    );
    const queue = { start: vi.fn(async () => undefined), createQueue: vi.fn(async () => undefined), work, stop: vi.fn(async () => undefined) } as unknown as PgBoss;
    const completed: string[] = [];
    const handlerFactory = (): ((job: { id: string; data: { doc_id: string; workspace_id: string } }) => Promise<void>) =>
      async (job) => {
        if (job.data.doc_id === 'doc_fail') throw new Error('boom');
        completed.push(job.id);
      };

    await setupWorker({
      pool: { end: vi.fn() } as unknown as Pool,
      queue,
      handler: vi.fn(),
      handlerFactory,
      batchSize: 2,
      logger: makeLogger(),
      setupDrain: vi.fn(),
    });

    const [, , registered] = work.mock.calls[0]!;
    await expect(
      registered([
        { id: 'job-fail', data: { doc_id: 'doc_fail', workspace_id: 'default' } },
        { id: 'job-ok', data: { doc_id: 'doc_ok', workspace_id: 'default' } },
      ]),
    ).rejects.toThrow(AggregateError);
    // The healthy sibling still ran to completion despite the sibling's throw.
    expect(completed).toEqual(['job-ok']);
  });

  it('passes drainables to setupGracefulDrain in correct order [queue.stop, pool.end]', async () => {
    const queueStop = vi.fn(async () => undefined);
    const poolEnd = vi.fn(async () => undefined);
    const queue = {
      start: vi.fn(async () => undefined),
      createQueue: vi.fn(async () => undefined),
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

describe('setupWorker webhook background work (#243)', () => {
  it('starts it after the queue and stops the reconciler before queue.stop', async () => {
    const order: string[] = [];
    const queue = {
      start: vi.fn(async () => {
        order.push('queue.start');
      }),
      createQueue: vi.fn(async () => undefined),
      work: vi.fn(async () => 'sub'),
      stop: vi.fn(async () => {
        order.push('queue.stop');
      }),
    } as unknown as PgBoss;
    const pool = {
      end: vi.fn(async () => {
        order.push('pool.end');
      }),
    } as unknown as Pool;
    const startWebhooks = vi.fn(async () => {
      order.push('webhooks.start');
      return { stop: () => order.push('reconciler.stop') };
    });
    let captured: SetupGracefulDrainOptions | undefined;

    await setupWorker({
      pool,
      queue,
      handler: vi.fn(),
      logger: makeLogger(),
      setupDrain: (opts) => {
        captured = opts;
      },
      startWebhooks,
      startHeartbeat: () => {
        order.push('heartbeat.start');
        return { stop: () => order.push('heartbeat.stop') };
      },
    });
    for (const drainable of captured?.drainables ?? []) await drainable();

    expect(order).toEqual([
      'queue.start',
      'webhooks.start',
      'heartbeat.start',
      'reconciler.stop',
      'queue.stop',
      'heartbeat.stop',
      'pool.end',
    ]);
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

    await handler({ id: 'job1', data: { doc_id: 'doc_abc', workspace_id: 'default' } });

    expect(executeStage).not.toHaveBeenCalled();
    expect(checkpointsRepo.writeCheckpoint).not.toHaveBeenCalled();
    expect(docsRepo.update).not.toHaveBeenCalled();
  });

  it('propagates executeStage throw → handler throws (so pg-boss DLQs at retryLimit:0)', async () => {
    const { docsRepo, checkpointsRepo } = makeRepos();
    (docsRepo.get as ReturnType<typeof vi.fn>).mockResolvedValue(makeDoc({ status: 'processing' }));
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
      handler({ id: 'job2', data: { doc_id: 'doc_abc', workspace_id: 'default' } }),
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
    // #74: stateful sim — get reflects status + the entry-stamped job_id; the
    // final ready transition is now a FENCED updateIfUnchanged (not update).
    let status: 'pending' | 'processing' | 'ready' | 'failed' | 'deleting' = 'pending';
    let jobId: string | null = null;
    const cur = () => makeDoc({ status, metadata: jobId === null ? {} : { job_id: jobId } });
    vi.mocked(docsRepo.get).mockImplementation(() => Promise.resolve(cur()));
    vi.mocked(docsRepo.update).mockImplementation((_ws, _id, input) => {
      if (input.status !== undefined) status = input.status;
      if (input.job_id !== undefined) jobId = input.job_id;
      return Promise.resolve(cur());
    });
    vi.mocked(docsRepo.updateIfUnchanged).mockImplementation((_ws, _id, input, expected) => {
      if (status !== expected.status || jobId !== expected.jobId) return Promise.resolve({ outcome: 'conflict' });
      if (input.status !== undefined) status = input.status;
      return Promise.resolve({ outcome: 'updated', document: cur() });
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

    await handler({ id: 'job3', data: { doc_id: 'doc_abc', workspace_id: 'default' } });

    // Pending → processing transition first, stamping the owning job id (#74)
    expect(docsRepo.update).toHaveBeenCalledWith('default', 'doc_abc', {
      status: 'processing',
      job_id: 'job3',
    });
    // 3 stages executed
    expect(executeStage).toHaveBeenCalledTimes(3);
    expect(executeStage.mock.calls.map((c) => c[0])).toEqual(['parsing', 'embedding', 'storing']);
    // 3 checkpoints written
    expect(checkpointsRepo.writeCheckpoint).toHaveBeenCalledTimes(3);
    // Final: fenced CAS processing → ready under this job's id (#74)
    expect(docsRepo.updateIfUnchanged).toHaveBeenLastCalledWith(
      'default',
      'doc_abc',
      { status: 'ready' },
      { status: 'processing', jobId: 'job3' },
    );
    expect(status).toBe('ready');
  });

  it('M9 EC-1: bumps the collection cache epoch on ingest completion', async () => {
    const { docsRepo, checkpointsRepo } = makeRepos();
    let status: 'pending' | 'processing' | 'ready' | 'failed' | 'deleting' = 'pending';
    vi.mocked(docsRepo.get).mockImplementation(() => Promise.resolve(makeDoc({ status })));
    vi.mocked(docsRepo.update).mockImplementation((_ws, _id, input) => {
      if (input.status !== undefined) status = input.status;
      return Promise.resolve(makeDoc({ status }));
    });
    const bumpCacheEpoch = vi.fn(async () => undefined);
    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage: vi.fn(async (stage: string) => ({ outputRef: `ref/${stage}`, ctx: {} })),
      logger: makeLogger(),
      collectionsRepo: { bumpCacheEpoch } as never,
    });
    await handler({ id: 'jobE', data: { doc_id: 'doc_abc', workspace_id: 'default' } });
    expect(bumpCacheEpoch).toHaveBeenCalledWith('default', 'col_x'); // doc's collection
  });

  it('M9 EC-1: a bump failure is fail-soft — ingest still completes (status: ready)', async () => {
    const { docsRepo, checkpointsRepo } = makeRepos();
    let status: 'pending' | 'processing' | 'ready' | 'failed' | 'deleting' = 'pending';
    let jobId: string | null = null;
    const cur = () => makeDoc({ status, metadata: jobId === null ? {} : { job_id: jobId } });
    vi.mocked(docsRepo.get).mockImplementation(() => Promise.resolve(cur()));
    vi.mocked(docsRepo.update).mockImplementation((_ws, _id, input) => {
      if (input.status !== undefined) status = input.status;
      if (input.job_id !== undefined) jobId = input.job_id;
      return Promise.resolve(cur());
    });
    vi.mocked(docsRepo.updateIfUnchanged).mockImplementation((_ws, _id, input, expected) => {
      if (status !== expected.status || jobId !== expected.jobId) return Promise.resolve({ outcome: 'conflict' });
      if (input.status !== undefined) status = input.status;
      return Promise.resolve({ outcome: 'updated', document: cur() });
    });
    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage: vi.fn(async (stage: string) => ({ outputRef: `ref/${stage}`, ctx: {} })),
      logger: makeLogger(),
      collectionsRepo: { bumpCacheEpoch: vi.fn(async () => { throw new Error('db down'); }) } as never,
    });
    await handler({ id: 'jobF', data: { doc_id: 'doc_abc', workspace_id: 'default' } });
    // The ingest still reached ready (via the fenced final CAS) despite the bump throwing.
    expect(status).toBe('ready');
  });

  // ─────────────────────────────────────────────────────────────────────
  // T3.2 — AbortController + setInterval(500) status poll lifecycle
  // (F-tests-1 / F-xval-3 / F-dom-pipe-2 BLOCKER cluster absorbed)
  //
  // EC-1: poll callback try/catch keeps polling alive on transient pg error
  // EC-2: get(docId) === undefined treated as 'deleting' (row DELETE'd race)
  // EC-7: clearInterval runs on ALL exit paths (normal / mid-stage / throw)
  // EC-9: terminal status (ready/failed) does NOT trigger abort
  // ─────────────────────────────────────────────────────────────────────

  it('T3.2 — handler creates AbortController per job AND threads signal to executeStage', async () => {
    const { docsRepo, checkpointsRepo } = makeRepos();
    vi.mocked(docsRepo.get).mockResolvedValue(makeDoc({ status: 'processing' }));
    const signals: (AbortSignal | undefined)[] = [];
    const executeStage = vi.fn<ExecuteStageFn>(async (_stage, _doc, _ctx, opts) => {
      signals.push(opts?.signal);
      return { outputRef: null, ctx: {} };
    });
    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage,
      logger: makeLogger(),
    });

    await handler({ id: 'jobA', data: { doc_id: 'doc_signal', workspace_id: 'default' } });

    // Every stage call received a signal; same controller instance
    expect(signals.length).toBeGreaterThan(0);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals.every((s) => s === signals[0])).toBe(true);
  });

  it('T3.2 — handler starts setInterval(500) polling status', async () => {
    vi.useFakeTimers();
    try {
      const { docsRepo, checkpointsRepo } = makeRepos();
      vi.mocked(docsRepo.get).mockResolvedValue(makeDoc({ status: 'processing' }));
      const executeStage = vi.fn(async () => {
        // Stall stage execution so the poll has time to tick.
        await new Promise((resolve) => setTimeout(resolve, 2000));
        return { outputRef: null, ctx: {} };
      });
      const handler = createIngestJobHandler({
        docsRepo,
        checkpointsRepo,
        executeStage,
        logger: makeLogger(),
      });

      const handlerPromise = handler({ id: 'jobP', data: { doc_id: 'doc_poll', workspace_id: 'default' } });

      // After 500ms the poll fires once
      await vi.advanceTimersByTimeAsync(500);
      const callsAfterFirstTick = vi.mocked(docsRepo.get).mock.calls.length;
      // After 1500ms total, poll fires 2 more times (and initial entry get + per-stage gets)
      await vi.advanceTimersByTimeAsync(1000);
      const callsAfterThreeTicks = vi.mocked(docsRepo.get).mock.calls.length;

      // At least the poll ticked between checkpoints
      expect(callsAfterThreeTicks).toBeGreaterThan(callsAfterFirstTick);

      await vi.runAllTimersAsync();
      await handlerPromise;
    } finally {
      vi.useRealTimers();
    }
  });

  it('T3.2 — handler aborts controller when poll observes status="deleting"', async () => {
    vi.useFakeTimers();
    try {
      const { docsRepo, checkpointsRepo } = makeRepos();
      let observedStatus: 'processing' | 'deleting' = 'processing';
      vi.mocked(docsRepo.get).mockImplementation(() =>
        Promise.resolve(makeDoc({ status: observedStatus })),
      );
      let capturedSignal: AbortSignal | undefined;
      const executeStage = vi.fn<ExecuteStageFn>(async (_stage, _doc, _ctx, opts) => {
        capturedSignal = opts?.signal;
        // Flip status mid-stage to trigger abort on next poll tick
        observedStatus = 'deleting';
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return { outputRef: null, ctx: {} };
      });
      const handler = createIngestJobHandler({
        docsRepo,
        checkpointsRepo,
        executeStage,
        logger: makeLogger(),
      });

      const handlerPromise = handler({ id: 'jobAB', data: { doc_id: 'doc_abort', workspace_id: 'default' } });
      await vi.advanceTimersByTimeAsync(600);
      // Signal should be aborted after the next poll tick observes 'deleting'
      expect(capturedSignal?.aborted).toBe(true);

      await vi.runAllTimersAsync();
      await handlerPromise.catch(() => undefined); // tolerate any throw
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not cancel itself when the database takes long to mark the document as processing', async () => {
    vi.useFakeTimers();
    try {
      const { docsRepo, checkpointsRepo } = makeRepos();
      let status: Document['status'] = 'pending';
      vi.mocked(docsRepo.get).mockImplementation(() => Promise.resolve(makeDoc({ status })));
      vi.mocked(docsRepo.update).mockImplementation(async (_ws, _id, input) => {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        if (input.status !== undefined) status = input.status;
        return makeDoc({ status });
      });
      const cancelled: boolean[] = [];
      const handler = createIngestJobHandler({
        docsRepo, checkpointsRepo, logger: makeLogger(),
        executeStage: (stage, _doc, _ctx, opts) => {
          cancelled.push(opts?.signal?.aborted === true);
          return Promise.resolve({ outputRef: stage, ctx: {} });
        },
      });
      const done = handler({ id: 'job', data: { doc_id: 'doc_abc', workspace_id: 'default' } });
      await vi.advanceTimersByTimeAsync(3_000);
      await done;
      expect(cancelled).toEqual([false, false, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T3.2 / EC-2 — handler aborts when poll observes get(docId) === undefined (row DELETE-d race)', async () => {
    vi.useFakeTimers();
    try {
      const { docsRepo, checkpointsRepo } = makeRepos();
      let getCalls = 0;
      vi.mocked(docsRepo.get).mockImplementation(() => {
        getCalls += 1;
        // Calls 1 (entry) + 2 (stage-loop iter) return doc; call 3+ is
        // the poll firing at t=500ms while the stage is mid-await — that
        // poll observes undefined.
        return Promise.resolve(getCalls <= 2 ? makeDoc({ status: 'processing' }) : undefined);
      });
      let capturedSignal: AbortSignal | undefined;
      const executeStage = vi.fn<ExecuteStageFn>(async (_stage, _doc, _ctx, opts) => {
        capturedSignal = opts?.signal;
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return { outputRef: null, ctx: {} };
      });
      const handler = createIngestJobHandler({
        docsRepo,
        checkpointsRepo,
        executeStage,
        logger: makeLogger(),
      });

      const handlerPromise = handler({ id: 'jobU', data: { doc_id: 'doc_undef', workspace_id: 'default' } });
      await vi.advanceTimersByTimeAsync(600);
      // undefined treated as deleting → controller aborted
      expect(capturedSignal?.aborted).toBe(true);

      await vi.runAllTimersAsync();
      await handlerPromise.catch(() => undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T3.2 / EC-1 — poll callback catches transient pg error and logs + continues', async () => {
    vi.useFakeTimers();
    try {
      const { docsRepo, checkpointsRepo } = makeRepos();
      const logger = makeLogger();
      let getCalls = 0;
      vi.mocked(docsRepo.get).mockImplementation(() => {
        getCalls += 1;
        // Calls 1 + 2 are entry + stage-loop iter (must succeed). Call 3+
        // is the poll firing during the stage await — first poll rejects
        // (transient pg); subsequent polls return doc (interval alive).
        if (getCalls <= 2) return Promise.resolve(makeDoc({ status: 'processing' }));
        if (getCalls === 3) return Promise.reject(new Error('transient pg blip'));
        return Promise.resolve(makeDoc({ status: 'processing' }));
      });
      const executeStage = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return { outputRef: null, ctx: {} };
      });
      const handler = createIngestJobHandler({
        docsRepo,
        checkpointsRepo,
        executeStage,
        logger,
      });

      const handlerPromise = handler({ id: 'jobE', data: { doc_id: 'doc_err', workspace_id: 'default' } });
      await vi.advanceTimersByTimeAsync(600);

      // The poll error was logged; the interval did NOT die.
      expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
        expect.objectContaining({ docId: 'doc_err' }),
        expect.stringMatching(/status poll error/),
      );

      await vi.runAllTimersAsync();
      await handlerPromise.catch(() => undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T3.2 / EC-7 — clearInterval runs when handler returns normally', async () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    try {
      const { docsRepo, checkpointsRepo } = makeRepos();
      vi.mocked(docsRepo.get).mockResolvedValue(makeDoc({ status: 'processing' }));
      const executeStage = vi.fn(async () => ({ outputRef: null, ctx: {} }));
      const handler = createIngestJobHandler({
        docsRepo,
        checkpointsRepo,
        executeStage,
        logger: makeLogger(),
      });

      const initialClearCount = clearSpy.mock.calls.length;
      await handler({ id: 'jobN', data: { doc_id: 'doc_norm', workspace_id: 'default' } });
      expect(clearSpy.mock.calls.length).toBeGreaterThan(initialClearCount);
    } finally {
      clearSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('T3.2 / EC-7 — clearInterval runs when handler throws mid-stage', async () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    try {
      const { docsRepo, checkpointsRepo } = makeRepos();
      vi.mocked(docsRepo.get).mockResolvedValue(makeDoc({ status: 'processing' }));
      const executeStage = vi.fn(async () => {
        throw new Error('boom');
      });
      const handler = createIngestJobHandler({
        docsRepo,
        checkpointsRepo,
        executeStage,
        logger: makeLogger(),
      });

      const initialClearCount = clearSpy.mock.calls.length;
      await expect(
        handler({ id: 'jobT', data: { doc_id: 'doc_throw', workspace_id: 'default' } }),
      ).rejects.toThrow(/boom/);
      expect(clearSpy.mock.calls.length).toBeGreaterThan(initialClearCount);
    } finally {
      clearSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('T3.2 / EC-9 — poll does NOT abort when status="ready" (terminal)', async () => {
    vi.useFakeTimers();
    try {
      const { docsRepo, checkpointsRepo } = makeRepos();
      let observedStatus: 'processing' | 'ready' = 'processing';
      vi.mocked(docsRepo.get).mockImplementation(() =>
        Promise.resolve(makeDoc({ status: observedStatus })),
      );
      let capturedSignal: AbortSignal | undefined;
      const executeStage = vi.fn<ExecuteStageFn>(async (_stage, _doc, _ctx, opts) => {
        capturedSignal = opts?.signal;
        // Status concurrently flips to terminal 'ready' (unlikely but defensive)
        observedStatus = 'ready';
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return { outputRef: null, ctx: {} };
      });
      const handler = createIngestJobHandler({
        docsRepo,
        checkpointsRepo,
        executeStage,
        logger: makeLogger(),
      });

      const handlerPromise = handler({ id: 'jobR', data: { doc_id: 'doc_ready', workspace_id: 'default' } });
      await vi.advanceTimersByTimeAsync(600);
      // 'ready' (terminal, NOT 'deleting') → NO abort
      expect(capturedSignal?.aborted).toBe(false);

      await vi.runAllTimersAsync();
      await handlerPromise.catch(() => undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T3.2 / EC-9 — poll does NOT abort when status="failed" (terminal)', async () => {
    vi.useFakeTimers();
    try {
      const { docsRepo, checkpointsRepo } = makeRepos();
      let observedStatus: 'processing' | 'failed' = 'processing';
      vi.mocked(docsRepo.get).mockImplementation(() =>
        Promise.resolve(makeDoc({ status: observedStatus })),
      );
      let capturedSignal: AbortSignal | undefined;
      const executeStage = vi.fn<ExecuteStageFn>(async (_stage, _doc, _ctx, opts) => {
        capturedSignal = opts?.signal;
        observedStatus = 'failed';
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return { outputRef: null, ctx: {} };
      });
      const handler = createIngestJobHandler({
        docsRepo,
        checkpointsRepo,
        executeStage,
        logger: makeLogger(),
      });

      const handlerPromise = handler({ id: 'jobF', data: { doc_id: 'doc_fail', workspace_id: 'default' } });
      await vi.advanceTimersByTimeAsync(600);
      expect(capturedSignal?.aborted).toBe(false);

      await vi.runAllTimersAsync();
      await handlerPromise.catch(() => undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  // F-inf-2 absorbed: stage error → docs.status='failed' transition fires
  it('F-inf-2 — on stage throw, handler transitions doc to status="failed"', async () => {
    const { docsRepo, checkpointsRepo } = makeRepos();
    const docsUpdateSpy = vi.mocked(docsRepo.update);
    // #74: the doc is owned by this job (job_id === 'jobX') so the catch marks it failed.
    vi.mocked(docsRepo.get).mockResolvedValue(makeDoc({ status: 'processing', metadata: { job_id: 'jobX' } }));
    const executeStage = vi.fn(async () => {
      throw new Error('stage exploded');
    });
    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage,
      logger: makeLogger(),
    });

    await expect(
      handler({ id: 'jobX', data: { doc_id: 'doc_fail_path', workspace_id: 'default' } }),
    ).rejects.toThrow(/stage exploded/);

    // Asserts status transition to 'failed' happened
    expect(docsUpdateSpy).toHaveBeenCalledWith('default', 'doc_fail_path', {
      status: 'failed',
      failure: expect.objectContaining({ code: 'internal_error' }) as unknown,
    });
  });

  it('logs why a document failed, with its causes and without the credential of an address', async () => {
    const { docsRepo, checkpointsRepo } = makeRepos();
    vi.mocked(docsRepo.get).mockResolvedValue(makeDoc({ status: 'processing', metadata: { job_id: 'jobX' } }));
    const logger = makeLogger();
    const cause = new Error('connect to postgres://u:hunter2@h:5432/d failed');
    const handler = createIngestJobHandler({
      docsRepo, checkpointsRepo, logger, executeStage: () => Promise.reject(new Error('stage exploded', { cause })),
    });

    await expect(handler({ id: 'jobX', data: { doc_id: 'doc_logged', workspace_id: 'default' } })).rejects.toThrow();

    expect(logger.error).toHaveBeenCalledWith(
      { docId: 'doc_logged', workspaceId: 'default', reason: expect.stringMatching(/stage exploded[^]*caused by: Error: connect to/) as unknown },
      'ingest failed',
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain('hunter2');
  });

  // F-inf-5 absorbed (review MEDIUM): re-entrancy guard pattern in
  // worker.ts:200-220 uses a `let polling = false` flag + try/finally
  // reset. Inspection-verified: only one tick can be in-flight at any
  // time (boolean state machine; no race because Node's event loop
  // serializes the setInterval callback bodies). The cancellation
  // chain end-to-end is exercised by
  // worker-pipeline-abort.integration.test.ts (BLOCKER absorption);
  // adding a unit test for the guard via vi.useFakeTimers proved
  // fragile (deadlock between fake-timer advance and the never-cleared
  // setInterval in the handler's await loop). The 3-line idiom is
  // self-evidently correct and integration coverage exists; a fragile
  // unit test would add noise without value.
  it.todo('F-inf-5 — re-entrancy guard (verified by inspection + integration)');

  // F-dom-inf-2026-06-07-2 absorbed (re-review HIGH): pending→processing
  // entry-transition writes used to sit OUTSIDE the try, leaking docs
  // stuck in 'pending' or 'processing' on entry-write failure. These two
  // tests pin the new behavior where the catch lane fires for BOTH the
  // entry transitions AND the stage-loop body.
  it('F-dom-inf-2026-06-07-2 — entry pending→processing write throw routes through catch (transitions to failed)', async () => {
    const { docsRepo, checkpointsRepo } = makeRepos();
    // #74: entry-throw leaves the doc {pending, this job's id=jobZ} — the catch
    // owns it (job_id === 'jobZ') and marks it failed (F-arch-pass2-1 preserved).
    vi.mocked(docsRepo.get).mockResolvedValue(makeDoc({ status: 'pending', metadata: { job_id: 'jobZ' } }));
    const docsUpdateSpy = vi.mocked(docsRepo.update);
    // First call (pending→processing) THROWS; second call (processing→failed) succeeds.
    let updateCount = 0;
    docsUpdateSpy.mockImplementation(async (_id, _patch) => {
      updateCount += 1;
      if (updateCount === 1) throw new Error('entry-transition pg failure');
      return makeDoc({ status: 'failed' });
    });
    const executeStage = vi.fn(async () => ({ outputRef: 'x', ctx: {} }));
    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage,
      logger: makeLogger(),
    });

    await expect(
      handler({ id: 'jobZ', data: { doc_id: 'doc_entry_fail', workspace_id: 'default' } }),
    ).rejects.toThrow(/entry-transition pg failure/);

    // The catch lane MUST have fired despite the throw originating
    // OUTSIDE the stage loop (in the entry transition).
    expect(docsUpdateSpy).toHaveBeenCalledTimes(2);
    expect(docsUpdateSpy).toHaveBeenNthCalledWith(2, 'default', 'doc_entry_fail', {
      status: 'failed',
      failure: expect.objectContaining({ code: 'internal_error' }) as unknown,
    });
    // Stage loop never ran because the entry transition threw first.
    expect(executeStage).not.toHaveBeenCalled();
  });

  // #74 CONC-01 — pg-boss cancel does not preempt an active handler, so a STALE
  // job (superseded by a concurrent re-ingest that enqueued a fresh job) must
  // fence itself out instead of racing the fresh job to a terminal state. These
  // deterministic tests simulate the re-ingest landing mid-flight.
  describe('#74 CONC-01 — stale job fences itself out of a concurrent re-ingest', () => {
    it('aborts mid-stage when a re-ingest hands the doc to a fresh job — never drives it to ready/failed', async () => {
      const { docsRepo, checkpointsRepo } = makeRepos();
      // The stale job (id "stale") claimed the doc; after its FIRST stage a
      // re-ingest resets it to pending and stamps a fresh job id.
      let status: 'pending' | 'processing' | 'ready' | 'failed' | 'deleting' = 'processing';
      let jobId: string | null = 'stale';
      const cur = () => makeDoc({ status, metadata: jobId === null ? {} : { job_id: jobId } });
      vi.mocked(docsRepo.get).mockImplementation(() => Promise.resolve(cur()));
      vi.mocked(docsRepo.update).mockImplementation((_ws, _id, input) => {
        if (input.status !== undefined) status = input.status;
        if (input.job_id !== undefined) jobId = input.job_id;
        return Promise.resolve(cur());
      });
      vi.mocked(docsRepo.updateIfUnchanged).mockImplementation((_ws, _id, input, expected) => {
        if (status !== expected.status || jobId !== expected.jobId) return Promise.resolve({ outcome: 'conflict' });
        if (input.status !== undefined) status = input.status;
        return Promise.resolve({ outcome: 'updated', document: cur() });
      });
      let stageCount = 0;
      const executeStage = vi.fn(async (stage: string) => {
        stageCount += 1;
        if (stageCount === 1) {
          // concurrent re-ingest lands: reset + fresh job
          status = 'pending';
          jobId = 'fresh';
        }
        return { outputRef: `ref/${stage}`, ctx: {} };
      });
      const handler = createIngestJobHandler({ docsRepo, checkpointsRepo, executeStage, logger: makeLogger() });

      await handler({ id: 'stale', data: { doc_id: 'doc_race', workspace_id: 'default' } });

      // The stale job stopped after detecting the fresh owner — it did NOT run
      // all 3 stages and did NOT write a terminal status.
      expect(executeStage.mock.calls.length).toBeLessThan(3);
      expect(status).toBe('pending'); // left for the fresh job — NOT 'ready' or 'failed'
    });

    it('final fenced CAS leaves a reset doc for the fresh job (no pending→ready throw → no failed corruption)', async () => {
      const { docsRepo, checkpointsRepo } = makeRepos();
      // The doc is reset to pending under a fresh job by the time the stale job
      // reaches its terminal transition (stages saw the stale id, then flipped).
      let status: 'pending' | 'processing' | 'ready' | 'failed' | 'deleting' = 'processing';
      const jobId = 'stale';
      const cur = () => makeDoc({ status, metadata: { job_id: jobId } });
      vi.mocked(docsRepo.get).mockImplementation(() => Promise.resolve(cur()));
      vi.mocked(docsRepo.update).mockImplementation((_ws, _id, input) => {
        if (input.status !== undefined) status = input.status;
        return Promise.resolve(cur());
      });
      vi.mocked(docsRepo.updateIfUnchanged).mockImplementation((_ws, _id, input, expected) => {
        if (status !== expected.status || jobId !== expected.jobId) return Promise.resolve({ outcome: 'conflict' });
        if (input.status !== undefined) status = input.status;
        return Promise.resolve({ outcome: 'updated', document: cur() });
      });
      // Stages run fully under the stale id, then a re-ingest resets right before
      // the final transition (job_id still 'stale' so stage loop didn't fence).
      const executeStage = vi.fn(async (stage: string) => {
        if (stage === 'storing') status = 'pending'; // re-ingest reset after last stage
        return { outputRef: `ref/${stage}`, ctx: {} };
      });
      const handler = createIngestJobHandler({ docsRepo, checkpointsRepo, executeStage, logger: makeLogger() });

      // Must NOT throw (the old blind update('ready') would throw pending→ready).
      await expect(
        handler({ id: 'stale', data: { doc_id: 'doc_final', workspace_id: 'default' } }),
      ).resolves.toBeUndefined();
      // The fenced CAS conflicted → doc left 'pending' for the fresh job, never 'failed'.
      expect(status).toBe('pending');
    });

    it('catch lane during the reset window (doc {pending, job_id cleared}) does NOT mark the re-ingested doc failed', async () => {
      const { docsRepo, checkpointsRepo } = makeRepos();
      // Stale job "stale" owns {processing, stale}. Its FIRST stage throws right
      // after a re-ingest reset landed: status→pending AND job_id CLEARED (null)
      // — the reingestMetadata reset — but before the fresh job_id was stamped.
      // The catch must NOT mark this (re-ingested) doc failed.
      let status: 'pending' | 'processing' | 'ready' | 'failed' | 'deleting' = 'processing';
      let jobId: string | null = 'stale';
      const cur = () => makeDoc({ status, metadata: jobId === null ? {} : { job_id: jobId } });
      vi.mocked(docsRepo.get).mockImplementation(() => Promise.resolve(cur()));
      vi.mocked(docsRepo.update).mockImplementation((_ws, _id, input) => {
        if (input.status !== undefined) status = input.status;
        return Promise.resolve(cur());
      });
      const executeStage = vi.fn(async () => {
        // re-ingest reset lands mid-stage: pending + job_id cleared, then throw.
        status = 'pending';
        jobId = null;
        throw new Error('aborted mid-stage by re-ingest');
      });
      const handler = createIngestJobHandler({ docsRepo, checkpointsRepo, executeStage, logger: makeLogger() });

      // The stage throw still propagates (pg-boss retires THIS job)...
      await expect(
        handler({ id: 'stale', data: { doc_id: 'doc_win', workspace_id: 'default' } }),
      ).rejects.toThrow(/aborted mid-stage/);
      // ...but the doc was NOT marked failed — it is left 'pending' for the fresh job.
      expect(status).toBe('pending');
    });
  });
});
