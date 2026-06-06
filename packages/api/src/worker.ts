/**
 * Async document ingest worker per ADR D2 — separate long-running process
 * from the HTTP server (src/server.ts). Boots pg-boss + registers the
 * `ingest_document` job handler + wires SIGTERM/SIGINT drain via the
 * in-tree `setupGracefulDrain` helper (T2.6 / Rule 9 exception (c)).
 *
 * Handler EC-3 absorbed: re-fetches doc.status BEFORE each pipeline stage
 * and aborts without further mutation if status === 'deleting'. The
 * DELETE handler (T4.2) transitions to 'deleting' + boss.cancel(jobId)
 * BEFORE cascade, but a still-running stage might land between those
 * steps — the per-stage re-fetch closes that race.
 *
 * EC-15 absorbed (BASE policy): ingest jobs are SENT with `retryLimit: 0`
 * via the producer at T4.2 (see `INGEST_SEND_OPTIONS` in queue.ts). In
 * pg-boss v10 `retryLimit` is a SendOption (producer side), NOT a
 * WorkOption (consumer side here). Failures land in pg-boss DLQ; the
 * operator triggers a NEW job via POST /v1/documents/:id/retry (which
 * honors per-stage checkpoints from T3.3 to skip already-completed
 * work). The "parsing-stage-only retry-1" nuance from EC-15's permissive
 * clause is DEFERRED to the `r4-api-parsing-retry-once-only` backlog
 * slice — pg-boss retryLimit applies to the whole job, not per-stage.
 *
 * pg-boss v10 work() handler shape: `(jobs: Job<T>[]): Promise<any>` —
 * batched. With default `batchSize: 1` the array has one job. The pure
 * single-job handler (`createIngestJobHandler`) returns one job logic;
 * `setupWorker` wraps it in a batch adapter before passing to
 * `queue.work()`.
 *
 * Drain ORDER is non-negotiable: `[() => queue.stop(), () => pool.end()]`.
 * Pool MUST close AFTER pg-boss drains in-flight jobs — otherwise jobs
 * lose their Postgres connection mid-write.
 *
 * @see ADR D1 + D2 (queue + worker pattern; pg-boss ^10.4.2 Node-20 compat)
 * @see ADR D3 (per-stage state machine + checkpoints)
 * @see EC-3 (deleting state for in-flight cancel coordination)
 * @see EC-15 (retry policy — base retryLimit:0 on send; parsing-1 deferred)
 * @see T2.6 setupGracefulDrain
 * @see T3.2 PostgresDocumentsRepository
 * @see T3.3 PostgresCheckpointsRepository
 */
import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';

import type { DrainLogger, SetupGracefulDrainOptions } from './server/lib/graceful-drain.js';
import { setupGracefulDrain } from './server/lib/graceful-drain.js';
import {
  isTerminal,
  nextStage,
  type IngestStage,
} from './server/lib/ingest-state-machine.js';
import { JOB_NAMES } from './server/lib/queue.js';
import type { TokenBucket } from './server/lib/token-bucket.js';
import type { CheckpointsRepository } from './server/store/checkpoints-store-pg.js';
import type {
  Document,
  DocumentsRepository,
} from './server/store/documents-store.js';

/**
 * F-arch-9 fix: derive STAGES via nextStage() from T2.4 state machine
 * instead of hard-coding the literal array. Single source of truth for
 * pipeline progression — if the state machine adds/removes a stage, the
 * worker iteration follows automatically.
 */
const STAGES: readonly IngestStage[] = (() => {
  const ordered: IngestStage[] = [];
  let current: IngestStage | undefined = nextStage('pending');
  while (current !== undefined) {
    ordered.push(current);
    current = nextStage(current);
  }
  return ordered;
})();

export interface IngestJobPayload {
  readonly id: string;
  readonly data: { readonly doc_id: string };
}

export interface WebhookDeliveryWriter {
  /**
   * F-xval-1 fix: persist a webhook_deliveries row per document status
   * transition. Real HTTP delivery is deferred to R4.1.6; this slice
   * seeds the table so the downstream slice has data to consume.
   */
  recordStatusTransition(args: {
    doc_id: string;
    from: string;
    to: string;
    at: Date;
  }): Promise<void>;
}

export interface IngestJobDeps {
  readonly docsRepo: DocumentsRepository;
  readonly checkpointsRepo: CheckpointsRepository;
  /**
   * Stage executor injected by the composition root (T4.3 wiring). At
   * unit-test time, a spy is injected; in production, the closure routes
   * to `looprag`'s `pipeline.ingest` fragment for the corresponding
   * stage. Returns `outputRef|null` recorded by the checkpoint writer.
   */
  readonly executeStage: (stage: IngestStage, doc: Document) => Promise<string | null>;
  readonly logger: DrainLogger;
  /**
   * F-wire-1 BLOCKER + F-arch-5 fix: token-bucket backpressure consumed
   * BEFORE embedding stages (the expensive OpenAI-cost path). Optional
   * for back-compat in test contexts; production composition root
   * always injects it.
   */
  readonly tokenBucket?: TokenBucket;
  /**
   * Provider/model key used for token-bucket consumption. Required when
   * tokenBucket is set.
   */
  readonly embedKey?: string;
  /**
   * F-xval-1 fix: writes webhook_deliveries rows on each status
   * transition (pending→processing, processing→ready, processing→failed,
   * etc.). Optional — when undefined, the worker just doesn't emit.
   */
  readonly webhookWriter?: WebhookDeliveryWriter;
}

/**
 * Pure factory — returns the SINGLE-job handler. Re-fetches `doc.status`
 * BEFORE each stage to honor EC-3 mid-flight cancel coordination.
 */
export function createIngestJobHandler(
  deps: IngestJobDeps,
): (job: IngestJobPayload) => Promise<void> {
  return async (job) => {
    const docId = job.data.doc_id;
    const initial = await deps.docsRepo.get(docId);
    if (initial === undefined) return; // deleted; idempotent skip
    if (initial.status === 'deleting') return; // EC-3 cancel before work started
    if (isTerminal(initial.status)) return; // already done/failed; idempotent skip
    if (initial.status === 'pending') {
      await deps.docsRepo.update(docId, { status: 'processing' });
      if (deps.webhookWriter !== undefined) {
        await deps.webhookWriter.recordStatusTransition({
          doc_id: docId,
          from: 'pending',
          to: 'processing',
          at: new Date(),
        });
      }
    }

    // F-arch-4 fix: read existing checkpoints to skip already-completed
    // stages on retry. Without this, POST /retry would re-pay the full
    // embedding cost.
    const completedStages = new Set(await deps.checkpointsRepo.listCompletedStages(docId));

    for (const stage of STAGES) {
      if (completedStages.has(stage)) {
        deps.logger.info({ docId, stage }, 'skipping completed stage');
        continue;
      }
      const doc = await deps.docsRepo.get(docId);
      if (doc === undefined) return;
      if (doc.status === 'deleting') return; // EC-3 mid-stage abort
      if (isTerminal(doc.status)) return;
      // F-wire-1 BLOCKER + F-arch-5 fix: token-bucket backpressure
      // BEFORE the embedding stage (the OpenAI-cost path).
      if (stage === 'embedding' && deps.tokenBucket !== undefined && deps.embedKey !== undefined) {
        await deps.tokenBucket.consume(deps.embedKey, 1);
      }
      const outputRef = await deps.executeStage(stage, doc);
      await deps.checkpointsRepo.writeCheckpoint(docId, stage, outputRef);
    }

    // F-db-3 fix: guard terminal transition — if a concurrent PATCH set
    // doc to a terminal/deleting state, the canTransition strict rule
    // would throw. Re-fetch + verify before issuing 'ready' transition.
    const finalDoc = await deps.docsRepo.get(docId);
    if (finalDoc === undefined) return;
    if (isTerminal(finalDoc.status)) return; // already ready/failed/deleting
    await deps.docsRepo.update(docId, { status: 'ready' });
    if (deps.webhookWriter !== undefined) {
      await deps.webhookWriter.recordStatusTransition({
        doc_id: docId,
        from: 'processing',
        to: 'ready',
        at: new Date(),
      });
    }
  };
}

export interface SetupWorkerDeps {
  readonly pool: Pool;
  readonly queue: PgBoss;
  readonly handler: (job: IngestJobPayload) => Promise<void>;
  readonly logger: DrainLogger;
  readonly drainTimeoutMs?: number;
  /** Test seam — production uses the default `setupGracefulDrain` from T2.6. */
  readonly setupDrain?: (opts: SetupGracefulDrainOptions) => void;
}

/**
 * Boot the worker: start pg-boss, register the ingest handler wrapped in
 * a pg-boss-v10 batch adapter, and wire SIGTERM/SIGINT graceful drain.
 */
export async function setupWorker(deps: SetupWorkerDeps): Promise<void> {
  await deps.queue.start();
  await deps.queue.work<{ doc_id: string }>(
    JOB_NAMES.INGEST_DOCUMENT,
    async (jobs) => {
      for (const job of jobs) {
        await deps.handler({ id: job.id, data: job.data });
      }
    },
  );
  const drain = deps.setupDrain ?? setupGracefulDrain;
  drain({
    drainables: [
      () => deps.queue.stop().then(() => undefined),
      () => deps.pool.end().then(() => undefined),
    ],
    timeoutMs: deps.drainTimeoutMs ?? 30_000,
    logger: deps.logger,
  });
}

// Boot — only executed when this file is the entry point (`pnpm worker`,
// `tsx src/worker.ts`, or `node --import tsx src/worker.ts`).
// NOT executed when this file is imported by tests.
//
// T4.3 composition root: resolves pool + queue, wires Postgres repos,
// builds the ingest handler with a placeholder `executeStage` (the
// pipeline-ingest fragment wiring against `looprag` lands in a
// future slice — `r4-api-worker-pipeline-wiring`). The current scaffold
// boots the queue + registers the handler; failed jobs land in DLQ as
// expected (EC-15 retryLimit:0 base policy honored).
if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  /* eslint-disable no-console */
  void (async (): Promise<void> => {
    const { resolveQueue } = await import('./server/lib/queue.js');
    const { resolvePool } = await import('./server.js');
    const { createPostgresDocumentsRepository } = await import(
      './server/store/documents-store-pg.js'
    );
    const { createPostgresCheckpointsRepository } = await import(
      './server/store/checkpoints-store-pg.js'
    );

    const logger: DrainLogger = {
      info: (obj, msg) => console.log(`[worker] ${msg}`, obj),
      error: (obj, msg) => console.error(`[worker] ${msg}`, obj),
    };
    const warn = (msg: string): void => {
      console.warn(msg);
    };

    const pool = resolvePool({ env: process.env, warn });
    const queue = resolveQueue({ env: process.env, warn });

    if (pool === undefined || queue === undefined) {
      console.error(
        '[worker] LOOPKNOWLEDGE_PG_URI required for worker boot — both pool and queue must resolve. Exiting 1.',
      );
      process.exit(1);
    }

    const docsRepo = createPostgresDocumentsRepository(pool);
    const checkpointsRepo = createPostgresCheckpointsRepository(pool);

    // F-arch-1 fix: placeholder executeStage writes a marker output_ref
    // and returns without producing chunks/embeddings. Plan Goal requires
    // "raw SELECT documents+chunks+embeddings counts > 0" — placeholder
    // CANNOT satisfy that. To prevent silent fake-ready deploys, the
    // worker entrypoint REFUSES to boot unless the operator opts in via
    // `LOOPKNOWLEDGE_ALLOW_PLACEHOLDER_WORKER=1`. Fail-closed per Unbreakable
    // Rule 3 Honestidade Extrema.
    //
    // Real pipeline.ingest wiring lands at slice
    // `r4-api-worker-pipeline-wiring` (out of scope for r4-api-documents
    // MVP per T4.1 EC-15 absorbed scope).
    if (process.env['LOOPKNOWLEDGE_ALLOW_PLACEHOLDER_WORKER'] !== '1') {
      console.error(
        '[worker] REFUSING TO BOOT — executeStage is a placeholder that does not produce chunks/embeddings. ' +
          'Production deploys with this entrypoint would silently transition every doc to status=ready ' +
          'with zero work performed. To opt in for dev/CI scaffolding, export ' +
          'LOOPKNOWLEDGE_ALLOW_PLACEHOLDER_WORKER=1. Real pipeline wiring lands at ' +
          'r4-api-worker-pipeline-wiring backlog slice.',
      );
      process.exit(1);
    }
    const executeStage = (stage: IngestStage, doc: Document): Promise<string | null> => {
      logger.info({ stage, doc_id: doc.id }, `placeholder executeStage ${stage}`);
      return Promise.resolve(`placeholder://stage/${stage}/doc/${doc.id}`);
    };

    const handler = createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage,
      logger,
    });

    await setupWorker({ pool, queue, handler, logger });
    console.log('[worker] looprag-api worker started; awaiting ingest_document jobs');
  })().catch((err) => {
    console.error('[worker] fatal boot error:', err);
    process.exit(1);
  });
  /* eslint-enable no-console */
}
