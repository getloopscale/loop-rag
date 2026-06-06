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
  type IngestStage,
} from './server/lib/ingest-state-machine.js';
import { JOB_NAMES } from './server/lib/queue.js';
import type { CheckpointsRepository } from './server/store/checkpoints-store-pg.js';
import type {
  Document,
  DocumentsRepository,
} from './server/store/documents-store.js';

const STAGES: readonly IngestStage[] = ['parsing', 'embedding', 'storing'];

export interface IngestJobPayload {
  readonly id: string;
  readonly data: { readonly doc_id: string };
}

export interface IngestJobDeps {
  readonly docsRepo: DocumentsRepository;
  readonly checkpointsRepo: CheckpointsRepository;
  /**
   * Stage executor injected by the composition root (T4.3 wiring). At
   * unit-test time, a spy is injected; in production, the closure routes
   * to `@usetheo/rag`'s `pipeline.ingest` fragment for the corresponding
   * stage. Returns `outputRef|null` recorded by the checkpoint writer.
   */
  readonly executeStage: (stage: IngestStage, doc: Document) => Promise<string | null>;
  readonly logger: DrainLogger;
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
    }

    for (const stage of STAGES) {
      const doc = await deps.docsRepo.get(docId);
      if (doc === undefined) return;
      if (doc.status === 'deleting') return; // EC-3 mid-stage abort
      if (isTerminal(doc.status)) return;
      const outputRef = await deps.executeStage(stage, doc);
      await deps.checkpointsRepo.writeCheckpoint(docId, stage, outputRef);
    }

    await deps.docsRepo.update(docId, { status: 'ready' });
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
