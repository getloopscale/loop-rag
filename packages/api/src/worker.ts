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
 * WorkOption (consumer side here). Failures land in pg-boss's
 * failed-state retention pool (pg-boss v10 stores failed jobs in-table;
 * there is no separate DLQ); the operator triggers a NEW job via POST
 * /v1/documents/:id/retry (which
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
import type { ConnectorProvider } from 'looprag-contract/connector';
import type { Connector } from 'looprag-core/connectors';
import { ocrEngineLimit } from 'looprag-core/loaders';
import type { StoreResult } from 'looprag-core/pipeline';
import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';

import { parseBatchSize } from './env-flags.js';
import type { OAuthTokenService } from './server/connectors/oauth-token-service.js';
import { keepsAuthors } from './server/connectors/source-origin.js';
import { reextractElements } from './server/handlers/documents-ingest-shared.js';
import { toDocumentFailure } from './server/ingest/ingest-failure.js';
import {
  isTerminal,
  nextStage,
  type IngestStage,
} from './server/ingest/ingest-state-machine.js';
import { warnWithoutFfmpeg } from './server/ingest/video-frames.js';
import { createWaitingFiles, readWaitingFile } from './server/ingest/waiting-files.js';
import { createServiceMetrics, metricsPortFrom, serveMetrics } from './server/metrics/service-metrics.js';
import { createWaitingStorage, originalStorageFrom } from './server/originals/original-storage.js';
import { resolveAnalyticsSink } from './server/providers/analytics-selection.js';
import type { DrainLogger, SetupGracefulDrainOptions } from './server/queue/graceful-drain.js';
import { setupGracefulDrain } from './server/queue/graceful-drain.js';
import { type IngestJobData, parseIngestConcurrency, reachTurn, WAITING_FILE } from './server/queue/ingest-jobs.js';
import {
  holdIngestLease,
  isPassingFailure,
  retryIngestLater,
  sendIngestAgain,
  startIngestRecovery,
} from './server/queue/ingest-recovery.js';
import { startMaintenance } from './server/queue/maintenance.js';
import { JOB_NAMES, ensureQueues } from './server/queue/queue.js';
import { relinkPages, type WikiRelinkJob } from './server/queue/wiki-relink.js';
import { startWorkerHeartbeat, workerHeartbeatFile } from './server/queue/worker-heartbeat.js';
import { endProcess } from './server/shared/end-process.js';
import { BootConfigError, validateBootEnvironment } from './server/shared/env-guard.js';
import { outliveLostConnection } from './server/shared/lost-connection.js';
import { redactUri } from './server/shared/redact-uri.js';
import { type AnalyticsSink, recordIngestSafe } from './server/store/analytics-sink.js';
import type { CheckpointsRepository } from './server/store/checkpoints-store.js';
import type { CollectionsRepository } from './server/store/collections-store.js';
import { SameTextInProgressError, type Document, type DocumentsRepository } from './server/store/documents-store.js';
import { createPostgresElementsRepository } from './server/store/elements-store-pg.js';
import { createWikiPagesReader } from './server/store/wiki-pages.js';
// r5 L2: types now live in worker-types.ts (breaks the worker<->stage-executor
// type cycle). Re-exported here so existing `from './worker.js'` importers
// (tests, integration) keep resolving unchanged.
import type { ExecuteStageFn, PipelineCtx } from './worker-types.js';

export type { ExecuteStageFn, PipelineCtx } from './worker-types.js';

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
  // r4-api-workspace-isolation: the job carries the owning workspace (stamped
  // at enqueue time by the handler that holds the Principal) so the worker — a
  // system actor with no HTTP request — can scope its repository calls.
  readonly data: IngestJobData;
}

// F-wire-5 absorbed: parameter type for createIngestJobHandler — consumed
// only in this file. The exported factory IS the public contract; this
// shape descriptor doesn't need a separate import surface.
interface IngestJobDeps {
  readonly docsRepo: DocumentsRepository;
  readonly checkpointsRepo: CheckpointsRepository;
  /**
   * Stage executor injected by the composition root (bootWorker). At
   * unit-test time, a spy is injected; in production, the closure routes
   * to `looprag` lib stage closures. Returns `{outputRef, ctx}` —
   * checkpoint writer reads outputRef; worker threads ctx between stages.
   */
  readonly executeStage: ExecuteStageFn;
  readonly logger: DrainLogger;
  /**
   * M9 caching layer — when present, the worker bumps the document's
   * collection `cache_epoch` on ingest COMPLETION (the authoritative
   * invalidation point, EC-1: the new content is only queryable once the
   * worker has persisted chunks/embeddings). Fail-soft: a bump failure logs
   * but never fails the ingest.
   */
  readonly collectionsRepo?: CollectionsRepository;
  /**
   * Issue #86 — per-tier ingest metering sink. When present, the worker emits one
   * `IngestEvent` at `ready` completion (fail-soft — an analytics write never fails
   * the ingest). Absent → no metering (the noop sink is used in queue-less/off mode).
   */
  readonly analyticsSink?: AnalyticsSink;
  /** Shows the other workers that this one is alive, until the job ends (#347). */
  /** Records that the turn of the job came (#422). */
  readonly reachTurn?: (data: IngestJobData) => Promise<void>;
  /** Sends the document again in a moment, while another one with the same text is being indexed (#546). */
  readonly waitForSameText?: (job: IngestJobPayload) => Promise<void>;
  /** Sends the document again after a failure that is likely to pass. False when that is over. */
  readonly retryLater?: (job: IngestJobPayload) => Promise<boolean>;
  readonly holdLease?: (workspaceId: string, documentId: string) => Promise<{ readonly stop: () => void }>;
  /** Reads the file of a document that waits for OCR, and stores its text (#540). */
  readonly readWaitingFile?: (doc: Document) => Promise<void>;
}

// Q3/T3.3 — tokenBucket consume moved INTO embedStage (lib closure
// reads bucket via embedStageDeps). Worker no longer references
// tokenBucket in IngestJobDeps; the composition root wires bucket
// directly into the embedStage closure passed via executeStage.

/**
 * Pure factory — returns the SINGLE-job handler.
 *
 * Per plan r4-api-worker-pipeline-wiring v1.1:
 *
 *  - T3.1: executeStage routes to lib stage closures (parsing → embedding
 *    → storing); ctx is threaded between iterations carrying ChunkedDoc
 *    → EmbeddedDoc → StoreResult.
 *  - T3.2: per-job AbortController + setInterval(500) status poll. Aborts
 *    the controller on `status === 'deleting'` OR `get() === undefined`
 *    (EC-2). Poll callback wrapped in try/catch (EC-1 — transient pg
 *    error MUST NOT silently disable polling). clearInterval in finally
 *    (EC-7 — runs on all exit paths).
 *  - T3.3: tokenBucket.consume is INSIDE embedStage (lib closure) —
 *    worker no longer references the bucket here.
 *  - T3.4: listCompletedStages skip-on-retry REMOVED (Q6 — was cosmetic
 *    with Q2 honest in-memory retry; writeCheckpoint kept for audit).
 *  - EC-3 propagation: storeStage may return `aborted: true` via ctx;
 *    worker skips final `status='ready'` transition (row is gone).
 */
/** The `job_id` a document row currently points at, or null when unset. */
function docJobId(metadata: Readonly<Record<string, unknown>>): string | null {
  return typeof metadata['job_id'] === 'string' ? metadata['job_id'] : null;
}

/**
 * #74 fencing: a running job is SUPERSEDED once a concurrent re-ingest enqueued a
 * FRESH job — the row's `job_id` then points at that newer job, not this one.
 * pg-boss `cancel` does not preempt an active handler, so the stale job must
 * fence itself out (abort mid-stage) — otherwise it writes stale/duplicate
 * chunks and races the fresh job to a terminal state. The worker stamps its own
 * `job.id` at the entry transition, so during normal processing the row points
 * at this job.
 *
 * A `null`/absent `job_id` is treated as NOT superseded (benefit of the doubt) —
 * the reset→pending window before the fresh `job_id` lands is caught atomically
 * by the FENCED final CAS (`updateIfUnchanged` expecting `{processing, job.id}`),
 * which also covers the status side; here we only need the definitive
 * different-owner signal so a legacy/empty-metadata row is never wrongly aborted.
 */
function isSupersededByReingest(doc: Document, ownerJobId: string): boolean {
  // (a) a re-ingest reset the row to `pending` mid-run (the worker set it to
  // `processing` at entry, so an observed `pending` means a re-ingest reset it —
  // this closes the CAS-reset→fresh-enqueue window so a stale job never stores
  // duplicate chunks), OR (b) a fresh job now owns the row (`job_id` changed).
  // `ready`/`failed` are the job's OWN terminal transitions — NOT supersession
  // (checked as `=== 'pending'`, not `!== 'processing'`, so the status poll does
  // not abort a normally-completing job). A `null`/absent job_id is NOT a
  // different owner (entry normally stamps it; a legacy/empty-metadata row is
  // never wrongly aborted) — the pending window is caught by (a).
  if (doc.status === 'pending') return true;
  const jid = docJobId(doc.metadata);
  return jid !== null && jid !== ownerJobId;
}

/** Background status poll — aborts on status='deleting', supersession (#74), OR row absence. */
function createStatusPoll(
  workspaceId: string,
  docId: string,
  ownerJobId: string,
  deps: Pick<IngestJobDeps, 'docsRepo' | 'logger'>,
): { controller: AbortController; pollTimer: ReturnType<typeof setInterval> } {
  const controller = new AbortController();
  let polling = false;
  const pollTimer = setInterval(() => {
    if (polling) return;
    polling = true;
    void (async () => {
      try {
        const fresh = await deps.docsRepo.get(workspaceId, docId);
        if (fresh === undefined || fresh.status === 'deleting' || isSupersededByReingest(fresh, ownerJobId)) {
          controller.abort();
        }
      } catch (err) {
        deps.logger.error({ err, docId }, 'status poll error; continuing');
      } finally {
        polling = false;
      }
    })();
  }, 500);
  return { controller, pollTimer };
}

/** An error with its causes, as text for the log. */
function reasonOf(error: unknown): string {
  const chain: string[] = [];
  let current = error;
  while (current instanceof Error && chain.length < 5) {
    chain.push(current.stack ?? String(current));
    current = current.cause;
  }
  return redactUri(chain.join('\ncaused by: '));
}

export function createIngestJobHandler(
  deps: IngestJobDeps,
): (job: IngestJobPayload) => Promise<void> {
  return async (job) => {
    const docId = job.data.doc_id;
    const workspaceId = job.data.workspace_id;
    await deps.reachTurn?.(job.data);
    const initial = await deps.docsRepo.get(workspaceId, docId);
    if (initial === undefined) return; // deleted; idempotent skip
    if (initial.status === 'deleting') return; // EC-3 cancel before work started
    if (isTerminal(initial.status)) return; // already done/failed; idempotent skip

    // Issue #86 — start the ingest-latency clock at claim time (used by the
    // per-tier metering event emitted on `ready` completion).
    const startedAt = Date.now();

    let poll: ReturnType<typeof createStatusPoll> | undefined;
    let lease: { readonly stop: () => void } | undefined;

    try {
      // F-dom-inf-2026-06-07-2 absorbed (re-review HIGH): the
      // pending→processing transition + first webhook write moved
      // INSIDE the try so a transient pg failure during the entry
      // transition also routes through the catch's processing→failed
      // lane (was previously OUTSIDE the try → leaked rows stuck in
      // 'pending' or 'processing' on entry-write failure).
      lease = await deps.holdLease?.(workspaceId, docId);
      if (initial.status === 'pending') {
        // #74: stamp this job's id as the row owner while claiming it. In the
        // normal case `job.id` already equals the enqueue-written `job_id`; the
        // stamp closes the enqueue-window and makes the fence below reliable.
        // Only the job id is written: `initial` may already be older than the row (#342).
        await deps.docsRepo.update(workspaceId, docId, {
          status: 'processing',
          job_id: job.id,
          ...(deps.waitForSameText === undefined ? {} : { unless_same_text_in_progress: true }),
        });
      }
      // T3.2 — per-job AbortController + background status poll (extracted for CC). Only from here on:
      // before, the document is still `pending`, which the poll takes for a newer job.
      poll = createStatusPoll(workspaceId, docId, job.id, deps);

      if (initial.metadata[WAITING_FILE] === true) {
        const claimed = await deps.docsRepo.get(workspaceId, docId);
        if (claimed === undefined || claimed.status !== 'processing' || isSupersededByReingest(claimed, job.id)) return;
        // The loop below reads the document again, and stops if a newer version took it meanwhile.
        if (claimed.metadata[WAITING_FILE] === true) await deps.readWaitingFile?.(claimed);
      }

      let ctx: PipelineCtx = {};

      for (const stage of STAGES) {
        const doc = await deps.docsRepo.get(workspaceId, docId);
        if (doc === undefined) return;
        if (doc.status === 'deleting') return; // EC-3 mid-stage abort
        if (isTerminal(doc.status)) return;
        // #74: a concurrent re-ingest superseded this job — abort BEFORE the
        // store stage writes stale chunks; the fresh job owns the doc now.
        if (isSupersededByReingest(doc, job.id)) return;

        // T3.1 — executeStage closure routes by stage name; receives ctx
        // from previous iteration; returns updated ctx. Signal threaded
        // through for AbortSignal-aware stages (embedding).
        const result = await deps.executeStage(stage, doc, ctx, {
          signal: poll.controller.signal,
        });
        ctx = result.ctx;

        // EC-3 propagation: storeStage detected concurrent DELETE; skip
        // the final ready transition (row is gone). Other stages don't
        // emit this sentinel.
        if (ctx.aborted === true) {
          return;
        }

        // T3.4: listCompletedStages skip-on-retry REMOVED. writeCheckpoint
        // kept for audit (readCheckpoints still exists as public API).
        await deps.checkpointsRepo.writeCheckpoint(workspaceId, docId, stage, result.outputRef);
      }

      // M9 EC-1 (review DC-HIGH-1): the storing stage already committed the
      // chunks/embeddings, so the new content is queryable NOW (the retriever
      // does not filter by status). Bump the collection epoch as the FIRST
      // post-store action — before the `ready` transition's get/update — to
      // minimise the window in which a pre-ingest cached answer could be served
      // against the new corpus. Uses `initial.collection_id` (the same doc).
      // Fail-soft (Rule 8): a bump failure never fails a successful ingest.
      if (deps.collectionsRepo !== undefined) {
        try {
          await deps.collectionsRepo.bumpCacheEpoch(workspaceId, initial.collection_id);
        } catch (bumpErr) {
          deps.logger.info(
            { doc_id: docId, collection_id: initial.collection_id, err: String(bumpErr) },
            'cache_epoch_bump_failed',
          );
        }
      }

      // F-db-3 fix + #74: complete via a FENCED compare-and-set. Write `ready`
      // ONLY while the doc is still `processing` under THIS job's id. If a
      // concurrent re-ingest reset it (status→pending) or handed it to a fresh
      // job (job_id changed), the CAS reports `conflict`/`not_found` and this
      // stale job aborts cleanly — instead of the old blind `update('ready')`
      // that threw `pending→ready` and drove the doc to `failed` (CONC-01).
      const finalOutcome = await deps.docsRepo.updateIfUnchanged(
        workspaceId,
        docId,
        { status: 'ready' },
        { status: 'processing', jobId: job.id },
      );
      if (finalOutcome.outcome !== 'updated') return; // superseded / deleted — the fresh job owns it

      // Issue #86 — emit per-tier ingest metering at the authoritative completion
      // point (one row per successfully-ingested document). Fail-soft: a metering
      // write never fails the ingest. `ingest_mode` is the resolved tier persisted
      // at create (default 'fast'); `chunk_count` comes from the store stage's
      // StoreResult; `mime` is the modality dimension (metadata.content_type).
      const stored = ctx.stored as StoreResult | undefined;
      const chunkCount = typeof stored?.chunk_count === 'number' ? stored.chunk_count : 0;
      const ingestMode =
        typeof initial.metadata['ingest_mode'] === 'string' ? initial.metadata['ingest_mode'] : 'fast';
      const mime =
        typeof initial.metadata['content_type'] === 'string' ? initial.metadata['content_type'] : undefined;
      await recordIngestSafe(deps.analyticsSink, {
        workspace_id: workspaceId,
        collection_id: initial.collection_id,
        ingest_mode: ingestMode,
        mime,
        chunk_count: chunkCount,
        latency_ms: Date.now() - startedAt,
      });
    } catch (err) {
      // F-dom-inf-2026-06-07-3 absorbed (re-review MEDIUM): clear the
      // poll timer FIRST so it cannot race the failed-state transition
      // writes below for a pg-pool connection slot. The duplicate
      // clearInterval is idempotent (Node ignores already-cleared
      // handles).
      clearInterval(poll?.pollTimer);
      if (err instanceof SameTextInProgressError && deps.waitForSameText !== undefined) return deps.waitForSameText(job);
      // F-inf-2 absorbed (review BLOCKER): on stage error, transition
      // doc to 'failed' so the processing→failed state-machine lane is
      // reachable AND POST /retry has a non-dead path to consume. The
      // throw is re-raised so pg-boss routes the failed job to the
      // 'failed' state retention pool (pg-boss v10 stores failed jobs
      // in-table; there is no separate DLQ — F-dom-inf-2026-06-07-1
      // terminology cleanup absorbed). Best-effort: update + webhook
      // are wrapped in try/catch so a transient pg failure during the
      // status write does not mask the original stage error.
      // #74: FENCE the failed-transition on OWNERSHIP (job_id), not status —
      // it must cover BOTH the entry-throw path (doc still `pending`, F-arch-
      // pass2-1) AND a stage error (doc `processing`), yet SKIP a doc a
      // concurrent re-ingest handed to a fresh job. So mark failed only while
      // this job still owns the row (`job_id === job.id`) and it is not already
      // terminal/deleting. Best-effort (matches the surrounding try/catch); the
      // stage error is still re-thrown below so pg-boss retires THIS job.
      try {
        const cur = await deps.docsRepo.get(workspaceId, docId);
        // Ownership here is by EXACT job_id, NOT status: the entry-write-throw
        // path (F-arch-pass2-1) leaves the doc `{pending, this job's id}` and
        // MUST still be marked failed. A re-ingest RESET clears job_id to null
        // (#74 CONC-01, reingestMetadata) — so `{pending, null}` is NOT this
        // job's and is correctly left for the fresh job (never marked failed).
        // A re-ingest that already handed the row to a fresh job (`job_id`
        // changed) is likewise not owned. No null-tolerance: a null job_id is
        // never THIS job's.
        const curJid = cur === undefined ? null : docJobId(cur.metadata);
        const owned = cur !== undefined && !isTerminal(cur.status) && cur.status !== 'deleting' && curJid === job.id;
        if (owned && isPassingFailure(err) && (await deps.retryLater?.(job)) === true) {
          deps.logger.info({ err: String(err), docId, retry: job.data.retry ?? 0 }, 'ingest failed for now; trying again later');
          return;
        }
        // Before the write: that one can fail for the same reason, and the document only says to look here.
        if (owned) deps.logger.error({ docId, workspaceId, reason: reasonOf(err) }, 'ingest failed');
        if (owned) await deps.docsRepo.update(workspaceId, docId, { status: 'failed', failure: toDocumentFailure(err) });
      } catch (transitionErr) {
        deps.logger.error(
          { err: transitionErr, docId },
          'failed-state transition error; original stage error preserved below',
        );
      }
      throw err;
    } finally {
      // EC-7 absorbed: clearInterval runs on ALL exit paths (normal
      // return / mid-stage return / thrown). Idempotent — already
      // cleared at the top of `catch` for the throw path; safe to
      // re-clear here.
      clearInterval(poll?.pollTimer);
      lease?.stop();
    }
  };
}

interface ConnectorSyncJob {
  readonly connection_id: string;
  readonly workspace_id: string;
  readonly only_failed?: boolean;
}

const CONNECTOR_SYNCS_AT_ONCE = 4;
const SAME_TEXT_WAIT_SECONDS = 3;

interface SetupWorkerDeps {
  readonly pool: Pool;
  readonly queue: PgBoss;
  readonly handler: (job: IngestJobPayload) => Promise<void>;
  /**
   * ROADMAP-v8 M4 — a factory that builds a FRESH ingest handler per job. When present, the
   * work callback uses it per job under `Promise.allSettled` so one job's failure does not
   * fail its siblings (EC-1). Absent → the sequential `handler` for-of path (byte-identical
   * to the pre-M4 behavior).
   *
   * v9-M2 (ADR 0009): the ORIGINAL reason for the per-job factory was the LLM extract
   * stage's shared-usage-sink race. That stage is deleted, so this no longer isolates a
   * usage sink. The factory is kept for the surviving reason above — per-job failure
   * isolation — and this note exists so the next reader does not go looking for the sink.
   */
  readonly handlerFactory?: () => (job: IngestJobPayload) => Promise<void>;
  /** ROADMAP-v8 M4 — pg-boss WorkOption batchSize (default 1 — the sequential default). */
  readonly batchSize?: number;
  /** How many documents this process indexes at once (#422). */
  readonly concurrency?: number;
  /** How many files that need OCR this process reads at once (#540). */
  readonly scanConcurrency?: number;
  readonly logger: DrainLogger;
  readonly drainTimeoutMs?: number;
  /** Test seam — production uses the default `setupGracefulDrain` from T2.6. */
  readonly setupDrain?: (opts: SetupGracefulDrainOptions) => void;
  /** M12 connector-foundation: optional per-connection sync handler. Registered
   * only when the connector env (vault key + Google OAuth app secret) is present. */
  readonly connectorSync?: (payload: ConnectorSyncJob) => Promise<void>;
  /** Writes again the links to a wiki page that has a new name (#356). */
  readonly wikiRelink?: (job: WikiRelinkJob) => Promise<unknown>;
  /**
   * #243: registers the webhook delivery consumer and starts the orphan reconciler, returning
   * the reconciler's handle. Tenant-spanning work, so it lives here and not in the API, which
   * only holds the workspace-scoped pool. Called after the queue started.
   */
  readonly startWebhooks?: () => Promise<{ readonly stop: () => void }>;
  /** Starts the sign of life the health check reads (#420). Called once the consumers are registered. */
  readonly startHeartbeat?: () => { readonly stop: () => void };
  /** Starts what the worker does now and then across every workspace: the trash, the vector index and the original files. */
  readonly startMaintenance?: () => { readonly stop: () => void };
  /** Publishes the size of the queues and the use of the heaviest workspaces (#425). */
  readonly startMetrics?: () => { readonly stop: () => void };
  /** Starts the recovery of the documents that no job will finish (#347). It spans every workspace. */
  readonly startIngestRecovery?: () => { readonly stop: () => void };
}

/**
 * Boot the worker: start pg-boss, register the ingest handler wrapped in
 * a pg-boss-v10 batch adapter, and wire SIGTERM/SIGINT graceful drain.
 */
export async function setupWorker(deps: SetupWorkerDeps): Promise<void> {
  await deps.queue.start();
  // Issue #118: create every app queue before registering consumers. pg-boss v10
  // requires the queue to exist; whichever entrypoint (server or worker) boots
  // first creates them — createQueue is idempotent, so calling it from both is safe.
  await ensureQueues(deps.queue);
  const batchSize = deps.batchSize ?? 1;
  const { handlerFactory } = deps;
  const runJobs = async (jobs: readonly PgBoss.Job<IngestJobData>[]): Promise<void> => {
      // ROADMAP-v8 M4: when a per-job handler factory is wired, run the batch CONCURRENTLY
      // with a FRESH handler per job, so one job's failure is isolated from its siblings.
      // (Its original driver — the deleted LLM extract stage's shared usage sink — is gone;
      // see the handlerFactory docstring.)
      //
      // HONEST pg-boss v10 semantics (review CONC-M4-01): a batch work callback is completed
      // ALL-OR-NOTHING — pg-boss `complete(name, jobIds)` on return, `fail(name, jobIds, err)` on
      // throw, over the WHOLE batch's ids. There is NO per-job retry from within a batch callback.
      // `allSettled` therefore does NOT isolate pg-boss retry; it isolates only EXECUTION — every
      // job's handler RUNS to completion (its doc-status side effects persist) before the batch
      // surfaces an AggregateError of the failures. Because ingest is sent with `retryLimit: 0`, a
      // failure is terminal regardless of batchSize, so batchSize>1 is an opt-in THROUGHPUT knob
      // (concurrent execution + per-job sink), NOT a per-job-retry mechanism. True per-job
      // completion/retry needs pg-boss manual complete/fail + retryLimit>0 — deferred to v9
      // (r4-api-worker-horizontal-scale). Default batchSize=1 keeps one-doc-at-a-time semantics.
      if (handlerFactory !== undefined) {
        const settled = await Promise.allSettled(
          jobs.map(async (job) => {
            const jobHandler = handlerFactory();
            await jobHandler({ id: job.id, data: job.data });
          }),
        );
        const failed = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected');
        if (failed.length > 0) {
          // Surface every failure (pg-boss fails the whole batch — honest, not per-job).
          throw new AggregateError(
            failed.map((f): unknown => f.reason),
            `${failed.length}/${jobs.length} ingest jobs failed (pg-boss fails the batch; retryLimit:0 → terminal)`,
          );
        }
        return;
      }
      // Pre-M4 sequential path (batchSize=1 by default): token-bucket backpressure + per-stage
      // status re-fetch assume ONE doc at a time. Byte-identical to the pre-M4 behavior.
      for (const job of jobs) {
        await deps.handler({ id: job.id, data: job.data });
      }
  };
  // Each call is a loop of its own that takes a job as soon as it ends one.
  for (let loop = 0; loop < (deps.concurrency ?? 1); loop += 1) {
    await deps.queue.work<IngestJobData>(JOB_NAMES.INGEST_DOCUMENT, { batchSize, pollingIntervalSeconds: 0.5 }, runJobs);
  }
  for (let loop = 0; loop < (deps.scanConcurrency ?? 1); loop += 1) {
    await deps.queue.work<IngestJobData>(JOB_NAMES.INGEST_SCAN, { batchSize: 1, pollingIntervalSeconds: 0.5 }, runJobs);
  }
  // M12 connector-foundation: register the connector-sync handler when wired.
  if (deps.connectorSync !== undefined) {
    const connectorSync = deps.connectorSync;
    // Several at once: a large source takes long, and the others would wait for it.
    for (let loop = 0; loop < CONNECTOR_SYNCS_AT_ONCE; loop += 1) {
      await deps.queue.work<ConnectorSyncJob>(JOB_NAMES.CONNECTOR_SYNC, async (jobs) => {
        for (const job of jobs) {
          await connectorSync(job.data);
        }
      });
    }
  }
  const { wikiRelink } = deps;
  if (wikiRelink !== undefined) {
    await deps.queue.work<WikiRelinkJob>(JOB_NAMES.WIKI_RELINK, async (jobs) => {
      for (const job of jobs) await wikiRelink(job.data);
    });
  }
  // F-pipe-11 absorbed: `async () => { await ... }` reads as "drain step"
  // unambiguously; the previous `.then(() => undefined)` was a TS type-narrow
  // trick (pg-boss v10 stop() resolves Promise<unknown> in some overloads;
  // setupGracefulDrain expects Promise<void>). The new form is semantically
  // equivalent at the same cost and clearer at the call site.
  const webhooks = deps.startWebhooks === undefined ? undefined : await deps.startWebhooks();
  const heartbeat = deps.startHeartbeat?.();
  const maintenance = deps.startMaintenance?.();
  const ingestRecovery = deps.startIngestRecovery?.();
  const metrics = deps.startMetrics?.();
  const drain = deps.setupDrain ?? setupGracefulDrain;
  drain({
    drainables: [
      // The reconciler stops first so no re-enqueue races a stopping queue.
      ...(webhooks === undefined
        ? []
        : [
            (): Promise<void> => {
              webhooks.stop();
              return Promise.resolve();
            },
          ]),
      ...(ingestRecovery === undefined
        ? []
        : [
            (): Promise<void> => {
              ingestRecovery.stop();
              return Promise.resolve();
            },
          ]),
      ...(maintenance === undefined
        ? []
        : [
            (): Promise<void> => {
              maintenance.stop();
              return Promise.resolve();
            },
          ]),
      async () => {
        await deps.queue.stop();
      },
      ...(metrics === undefined ? [] : [(): Promise<void> => Promise.resolve(metrics.stop())]),
      // Before the pool closes, so that the last ping does not fail and log an outage.
      ...(heartbeat === undefined
        ? []
        : [
            (): Promise<void> => {
              heartbeat.stop();
              return Promise.resolve();
            },
          ]),
      async () => {
        await deps.pool.end();
      },
    ],
    timeoutMs: deps.drainTimeoutMs ?? 30_000,
    logger: deps.logger,
  });
}

/**
 * F-arch-12 absorbed: extracted the boot block into a testable
 * `bootWorker` factory. The `import.meta.url === file://...` idiom (which
 * is fragile under symlinks / pnpm shims / tsx loader path normalisation)
 * is now confined to the bottom-of-file guard; the orchestration logic is
 * a pure async function exercised by unit tests via `boot.test.ts`.
 *
 * T4.3 composition root: resolves pool + queue, wires Postgres repos,
 * builds the ingest handler with a placeholder `executeStage` (the
 * pipeline-ingest fragment wiring against `looprag` lands in a
 * future slice — `r4-api-worker-pipeline-wiring`). The current scaffold
 * boots the queue + registers the handler; failed jobs land in
 * pg-boss's failed-state retention pool as expected (EC-15
 * retryLimit:0 base policy honored).
 *
 * Injection seams for testability:
 *   - `env`     — `process.env` substitute so tests can flip env flags.
 *   - `logFns`  — console.{log,warn,error} substitutes captured by tests.
 *   - `exit`    — process.exit substitute so tests can assert exit codes
 *                 without terminating the test runner.
 *   - `loadModules` — dynamic-import factory; tests inject stubs so the
 *                 prod Postgres modules are not loaded.
 */
/* eslint-disable no-console */
export interface BootWorkerDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly logFns?: {
    info: (msg: string, ...args: unknown[]) => void;
    warn: (msg: string, ...args: unknown[]) => void;
    error: (msg: string, ...args: unknown[]) => void;
  };
  /** ADR 0008 D3: does NOT terminate the process. The default sets `process.exitCode`; Node exits
   * on its own when the event loop drains, and output buffered in a pipe survives. */
  readonly exit?: (code: number) => void;
  readonly loadModules?: () => Promise<{
    resolveQueue: (deps: {
      env: NodeJS.ProcessEnv;
      warn: (msg: string) => void;
      pool?: Pool;
    }) => PgBoss | undefined;
    resolvePool: (deps: {
      env: NodeJS.ProcessEnv;
      warn: (msg: string) => void;
      asynchronousCommit?: boolean;
    }) => Pool | undefined;
    createPostgresDocumentsRepository: (pool: Pool) => DocumentsRepository;
    createPostgresCheckpointsRepository: (pool: Pool) => CheckpointsRepository;
    /** M9 — optional; when present, the worker bumps the collection cache
     * epoch on ingest completion. Older injected loaders that omit it simply
     * skip the bump (TTL still expires stale entries). */
    createPostgresCollectionsRepository?: (pool: Pool) => CollectionsRepository;
    /** loopscale#474 — refuses a pool whose role is not a contained `rag_worker`. The default
     * loader always supplies it; an injected loader that omits it skips the check. */
    assertWorkerRole?: (pool: Pool) => Promise<unknown>;
  }>;
}

// F-dom-13 absorbed: redact credential-shaped keys before logging the
// arbitrary `obj`. Today no caller passes a pg-boss job object that
// includes connection info, but the seam is here so a future caller
// (or a misconfigured operator) cannot leak LOOPRAG_PG_URI password
// via console output. Mask-on-name covers pass*, secret*, token*,
// *key (case-insensitive) — the conventional ENV / credential nouns.
function redactCredentialKeys(obj: unknown): unknown {
  if (obj === null || typeof obj !== 'object') return obj;
  const masked: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    masked[k] = /pass|secret|token|key$/i.test(k) ? '[REDACTED]' : v;
  }
  return masked;
}

/**
 * Per-provider connector builder set — each builder closes over its own typed
 * client + connector constructors at the call site (so the dispatch stays a
 * pure, unit-testable function, F-arch-12 pattern). Keyed by `provider_id`.
 *
 * THE `Record<ConnectorProvider, …>` BELOW IS THE DRIFT GATE (plan v9-M0 ADR D5).
 * Adding a provider to CONNECTOR_PROVIDERS without wiring a builder here is a `tsc`
 * failure naming the missing key. Do NOT relax it to `Record<string, …>` or back to a
 * hand-written interface — that is exactly how the 14-vs-12 gap this replaced arose
 * (14 hand-written keys against a 12-member enum, delta `confluence` + `jira`, both
 * already served over HTTP). The in-house precedent is
 * `packages/core/src/domain/embedders/openai-tables.ts`, which uses
 * `as const satisfies Record<Union, …>` three times.
 *
 * Provenance of the individual builders, consolidated from the per-member comments the
 * mapped type replaces: google-drive / notion / microsoft-365 (original set); s3 (M15,
 * raw decrypted credential JSON); web (M16, plaintext crawl config, no credential);
 * slack (M17, resolved never-refreshing bot token); confluence + jira (M18, resolved
 * Atlassian access token); dropbox (v4 M0), gmail (v4 M1), github (v4 M2, api-key axis),
 * salesforce (v4 M3, config axis, self-refresh), box (v4 M4), zendesk (v4 M5).
 */
export type ConnectorBuilderSet = Readonly<
  Record<ConnectorProvider, (credentialMaterial: string) => Connector>
>;

/**
 * Dispatch a `Connector` by `provider_id` (google-drive / notion / microsoft-365 /
 * s3). Fails LOUD on an unrecognized provider_id (Rule 8 fail-fast) rather than
 * silently mis-dispatching. The second arg is the credential MATERIAL — a resolved
 * access token (OAuth) or the raw credential JSON (s3, api-key). Pure — no env, no I/O.
 */
export function buildConnectorFactory(
  builders: ConnectorBuilderSet,
): (providerId: string, credentialMaterial: string) => Connector {
  return (providerId, credentialMaterial) => {
    const build =
      providerId === 'google-drive'
        ? builders['google-drive']
        : providerId === 'notion'
          ? builders.notion
          : providerId === 'microsoft-365'
            ? builders['microsoft-365']
            : providerId === 's3'
              ? builders.s3
              : providerId === 'web'
                ? builders.web
                : providerId === 'slack'
                  ? builders.slack
                  : providerId === 'confluence'
                    ? builders.confluence
                    : providerId === 'jira'
                      ? builders.jira
                      : providerId === 'dropbox'
                        ? builders.dropbox
                        : providerId === 'gmail'
                          ? builders.gmail
                          : providerId === 'github'
                            ? builders.github
                            : providerId === 'salesforce'
                              ? builders.salesforce
                              : providerId === 'box'
                                ? builders.box
                                : providerId === 'zendesk'
                                  ? builders.zendesk
                                  : undefined;
    if (build === undefined) {
      throw new Error(`buildConnectorFactory: unknown provider_id "${providerId}"`);
    }
    return build(credentialMaterial);
  };
}

/**
 * The intrinsically non-OAuth (`api-key`) providers — `tokenService` returns
 * `undefined` for these so the sync SKIPS the OAuth token step (M15 ADR-1). The
 * invariant "`undefined` ⟺ api-key provider" is what `connector-sync` relies on;
 * an OAuth provider whose service is unconfigured FAILS LOUD instead (see below).
 */
const NON_OAUTH_PROVIDERS = new Set(['s3', 'web', 'github', 'salesforce', 'zendesk']); // s3/github/salesforce=config, web=none — all skip the shared token service

/**
 * Per-provider token service (M14 ADR-3 + M15 ADR-1). An `api-key` provider (`s3`)
 * returns `undefined` — the sync skips the token step and passes the raw credential.
 * An OAuth provider uses its own refresher when wired; `notion` (never-refreshing)
 * uses whichever OAuth service exists. An OAuth provider with NO configured service
 * THROWS (fail-fast, Rule 8) rather than silently returning `undefined` — that would
 * misclassify it as api-key and hand its encrypted refresh-token JSON to the
 * connector as raw material. An S3-only deployment is valid: `s3` short-circuits to
 * `undefined` before any OAuth service is needed. Pure.
 */
export function buildTokenServiceFor(services: {
  readonly google?: OAuthTokenService;
  readonly microsoft?: OAuthTokenService;
  readonly atlassian?: OAuthTokenService;
  readonly dropbox?: OAuthTokenService;
  readonly box?: OAuthTokenService;
}): (providerId: string) => OAuthTokenService | undefined {
  const fallback = services.google ?? services.microsoft;
  return (providerId) => {
    if (NON_OAUTH_PROVIDERS.has(providerId)) return undefined; // intrinsically non-OAuth
    // M18: confluence + jira share ONE Atlassian rotating-refresh service. The EXPLICIT
    // branch is load-bearing — without it these would hit the `fallback` (Google's
    // refresher → wrong token endpoint → every refresh fails). NOT in NON_OAUTH_PROVIDERS.
    const service =
      providerId === 'microsoft-365'
        ? services.microsoft ?? fallback
        : providerId === 'google-drive' || providerId === 'gmail'
          ? services.google ?? fallback // v4 M1: Gmail reuses the SAME Google refresher (ADR-2)
          : providerId === 'confluence' || providerId === 'jira'
            ? services.atlassian ?? fallback
            : providerId === 'dropbox'
              ? services.dropbox ?? fallback // v4 M0: Dropbox's own refresher (explicit, no wrong-endpoint drift)
              : providerId === 'box'
                ? services.box ?? fallback // v4 M4: Box's own rotating-refresh service
                : fallback; // notion (never refreshes) + any other OAuth provider
    if (service === undefined) {
      throw new Error(
        `buildTokenServiceFor: OAuth provider "${providerId}" has no configured token service`,
      );
    }
    return service;
  };
}

/**
 * M16: the connector-sync consumer ALWAYS wires when the worker boots — the `web`
 * (no-credential) provider needs neither a vault nor OAuth env, so there is always a
 * provider to serve. The vault and the per-provider OAuth token services are built
 * conditionally on their own env INSIDE the block; a credential-bearing connection in
 * a vault-less deploy fails-closed at sync time. (Prior M15 semantics gated on the
 * vault key; M16 opens the gate so a web-only deploy also gets the consumer.)
 */
export function connectorsEnabled(): boolean {
  return true;
}

export async function bootWorker(deps: BootWorkerDeps): Promise<void> {
  const log = deps.logFns ?? {
    info: (msg, ...args) => console.log(msg, ...args),
    warn: (msg, ...args) => console.warn(msg, ...args),
    error: (msg, ...args) => console.error(msg, ...args),
  };
  const exit = deps.exit ?? endProcess;

  // SHAPE GATE (#134, ADR 0008 D2): BEFORE loading any module.
  //
  // The gate that existed below (`pool === undefined || queue === undefined`) covers ONLY the
  // absent case: `resolvePool`/`resolveQueue` return `undefined` only when the variable is
  // empty, and neither validates the prefix. A malformed value (`mysql://x`) got through, and
  // `pg` fell back to the libpq defaults, connecting cleanly to a PHANTOM database on localhost.
  //
  // The validation has existed since v9-M1 and was applied only to the HTTP entrypoint. This is the
  // second long-lived process, and it did not call it.
  try {
    validateBootEnvironment(deps.env);
  } catch (err) {
    if (err instanceof BootConfigError) {
      log.error(`[worker] ${err.message}`, { variable: err.variable });
      exit(1);
      return;
    }
    throw err;
  }

  const loadModules =
    deps.loadModules ??
    (async () => {
      const { resolveQueue } = await import('./server/queue/queue.js');
      const { resolvePool } = await import('./server.js');
      const { assertWorkerRole } = await import('./server/shared/db-role-guard.js');
      const { createPostgresDocumentsRepository } = await import(
        './server/store/documents-store-pg.js'
      );
      const { createPostgresCheckpointsRepository } = await import(
        './server/store/checkpoints-store-pg.js'
      );
      const { createPostgresCollectionsRepository } = await import(
        './server/store/collections-store-pg.js'
      );
      return {
        resolveQueue,
        resolvePool,
        assertWorkerRole,
        createPostgresDocumentsRepository,
        createPostgresCheckpointsRepository,
        createPostgresCollectionsRepository,
      };
    });

  const modules = await loadModules();

  const logger: DrainLogger = {
    info: (obj, msg) => log.info(`[worker] ${msg}`, redactCredentialKeys(obj)),
    error: (obj, msg) => log.error(`[worker] ${msg}`, redactCredentialKeys(obj)),
  };
  const warn = (msg: string): void => log.warn(msg);

  // The worker deliberately uses the RAW pool: it drains jobs belonging to many
  // workspaces, so there is no single workspace to scope it to.
  //
  // Since migration 0027 that means it MUST connect as the `rag_worker` role —
  // the one the *_worker_cross_workspace policies grant — or every query it runs
  // will match zero rows. That failure is quiet by nature: the worker keeps
  // draining jobs and reports success while persisting nothing, so this is the
  // deployment detail to verify first if ingestion goes silent.
  // What a crash of the database takes from it is done again: the job is still there.
  const pool = modules.resolvePool({ env: deps.env, warn, asynchronousCommit: true });
  const queue = modules.resolveQueue({ env: deps.env, warn, ...(pool === undefined ? {} : { pool }) });

  if (pool === undefined || queue === undefined) {
    log.error(
      '[worker] LOOPRAG_PG_URI required for worker boot — both pool and queue must resolve. Exiting 1.',
    );
    exit(1);
    return; // unreachable in prod; preserves the contract for fake `exit` in tests
  }

  if (modules.assertWorkerRole !== undefined) {
    try {
      await modules.assertWorkerRole(pool);
    } catch (err) {
      log.error(`[worker] ${err instanceof Error ? err.message : String(err)}`);
      try {
        await pool.end();
      } catch {
        // The refusal logged above is the failure being reported; closing is best effort.
      }
      exit(1);
      return;
    }
  }

  // A connector can bring a video too.
  void warnWithoutFfmpeg(warn);

  // T4.1: LOOPRAG_ALLOW_PLACEHOLDER_WORKER env gate REMOVED. With real
  // executeStage wired below (T3.1 + lib stage closures from T1.1-T1.4),
  // the gate's safety function is fulfilled by the implementation.
  // Continuing to require the env would violate Unbreakable Rule 3.

  const docsRepo = modules.createPostgresDocumentsRepository(pool);
  const checkpointsRepo = modules.createPostgresCheckpointsRepository(pool);
  // M9 — optional collections repo for the authoritative cache-epoch bump on
  // ingest completion (EC-1). Absent when an injected loader omits it.
  const collectionsRepo = modules.createPostgresCollectionsRepository?.(pool);

  // T3.1 + T4.1 — composition root wires real lib stage closures into
  // executeStage. Defaults: TXT loader (R1.1) + recursive character
  // chunker (R1.2) + stub embedder when OPENAI_API_KEY absent OR OpenAI
  // embedder when present (R1.3). Token-bucket per-(provider,model)
  // shared across jobs (Q3). Operators with custom needs (PDF / MD /
  // HTML loaders, custom chunker tuning) override loadModules to inject
  // their own buildStageExecutor.
  const { buildDefaultStageExecutor, defaultBucket } = await import('./worker-stage-executor.js');
  // ROADMAP-v8 M4 — ONE shared embedding-rate token bucket, built at boot and injected into every
  // per-job stage executor so the rate ceiling is shared (not multiplied per job — review CONC-M4-02).
  // It counts in the database, so that several workers share it as well (#330).
  const sharedTokenBucket = defaultBucket(deps.env, pool);
  // v9-M3 T3.1 — ONE breaker registry per worker process, built here at the composition
  // root and shared across per-job stage executors. Per-job registries would give each
  // job its own circuit, which could never accumulate enough failures to open.
  const { createBreakerRegistry } = await import('./server/resilience/breaker-registry.js');
  const { createExternalCallRecorder } = await import('./server/resilience/external-call-metrics.js');
  // Pillar (c) of the wiring triad on the WORKER path: without a recorder the ingest
  // breaker would open silently and an operator could not answer "when did the
  // embeddings circuit for this deployment open?" — the exact blind spot ADR D4 exists
  // to remove, and the one the reference corpus has universally. The worker has no
  // metrics HTTP surface, so the readable channel here is the structured log line; the
  // in-process counters are still there for a future scrape endpoint.
  const sharedBreakerRegistry = createBreakerRegistry({
    recorder: createExternalCallRecorder({
      logger: { info: logger.info, warn: logger.info, error: logger.error },
    }),
  });
  const originalStorage = originalStorageFrom(deps.env);
  const waitingFiles = createWaitingFiles(pool, originalStorage);
  const elements = createPostgresElementsRepository(pool);
  const buildIngestHandler = (): ((job: IngestJobPayload) => Promise<void>) => {
    const executeStage = buildDefaultStageExecutor({
      pool,
      env: deps.env,
      logger,
      tokenBucket: sharedTokenBucket,
      breakers: sharedBreakerRegistry,
    });
    // Issue #86 — resolve the per-tier ingest metering sink (honors
    // LOOPRAG_ANALYTICS=off + pool presence, same as the HTTP app).
    // #203: the pg sink reports its fail-soft write and read failures through `logger.warn`.
    // Without a logger those warnings were dropped on the worker, where batch ingest runs.
    const analyticsSink = resolveAnalyticsSink({
      env: deps.env,
      pool,
      logger: {
        info: logger.info,
        warn: (obj, msg) => log.warn(`[worker] ${msg}`, redactCredentialKeys(obj)),
        error: logger.error,
      },
    });
    return createIngestJobHandler({
      docsRepo,
      checkpointsRepo,
      executeStage,
      logger,
      analyticsSink,
      reachTurn: (data) => reachTurn(pool, data),
      readWaitingFile: (doc) =>
        readWaitingFile(
          {
            documents: docsRepo,
            files: waitingFiles,
            onText: ({ id, workspace_id, collection_id }, text) =>
              reextractElements({ elementIngest: { repository: elements } }, workspace_id, id, collection_id, text, 'text'),
          },
          doc,
        ),
      waitForSameText: (job) =>
        sendIngestAgain(pool, queue, job, { startAfterSeconds: SAME_TEXT_WAIT_SECONDS, retry: job.data.retry }),
      retryLater: (job) => retryIngestLater(pool, queue, job),
      holdLease: (workspaceId, documentId) =>
        holdIngestLease(pool, workspaceId, documentId, (err) =>
          logger.error({ err, documentId }, 'could not renew the lease of the document; trying again'),
        ),
      ...(collectionsRepo !== undefined ? { collectionsRepo } : {}),
    });
  };
  const handler = buildIngestHandler();

  // M12/M14 connector-foundation: wire the connector-sync handler when the vault
  // key is present AND at least one provider's OAuth app credentials are present.
  // Google and Microsoft are INDEPENDENT — a Microsoft-only (or Google-only)
  // deployment wires its own sync consumer. Absent → the worker does not register
  // CONNECTOR_SYNC (the sync route returns 202 but no consumer runs).
  const vaultKey = deps.env['CONNECTOR_VAULT_KEY'];
  const gClientId = deps.env['GOOGLE_OAUTH_CLIENT_ID'];
  const gClientSecret = deps.env['GOOGLE_OAUTH_CLIENT_SECRET'];
  const mClientId = deps.env['MICROSOFT_OAUTH_CLIENT_ID'];
  const mClientSecret = deps.env['MICROSOFT_OAUTH_CLIENT_SECRET'];
  const aClientId = deps.env['ATLASSIAN_OAUTH_CLIENT_ID'];
  const aClientSecret = deps.env['ATLASSIAN_OAUTH_CLIENT_SECRET'];
  const dClientId = deps.env['DROPBOX_OAUTH_CLIENT_ID'];
  const dClientSecret = deps.env['DROPBOX_OAUTH_CLIENT_SECRET'];
  const sfClientId = deps.env['SALESFORCE_OAUTH_CLIENT_ID'] ?? '';
  const sfClientSecret = deps.env['SALESFORCE_OAUTH_CLIENT_SECRET'] ?? '';
  const bxClientId = deps.env['BOX_OAUTH_CLIENT_ID'];
  const bxClientSecret = deps.env['BOX_OAUTH_CLIENT_SECRET'];
  let connectorSync:
    | ((payload: ConnectorSyncJob) => Promise<void>)
    | undefined;
  // M16: the connector-sync consumer always wires (the `web` provider needs no
  // credential). The vault + OAuth token services are built conditionally on their
  // own env inside; a web-only deploy runs with neither.
  if (connectorsEnabled()) {
    const [{ createCredentialVault }, { createOAuthTokenService }, { createGoogleTokenRefresher }, { createGoogleDriveClient }, { createGoogleDriveConnector }, { createNotionClient }, { createNotionConnector }, { createMicrosoft365TokenRefresher }, { createMicrosoft365Client }, { createMicrosoft365Connector }, { createS3Client, parseS3Config }, { createS3Connector }, { createWebCrawlerConnector, parseWebConfig }, { createUndiciPageFetcher, createRobotsChecker, createUndiciRawFetch, USER_AGENT: WEB_USER_AGENT }, { createSlackConnector }, { createSlackClient }, { createAtlassianTokenRefresher }, { createConfluenceClient }, { createConfluenceConnector }, { createJiraClient }, { createJiraConnector }, { createDropboxTokenRefresher }, { createDropboxClient }, { createDropboxConnector }, { createGmailClient }, { createGmailConnector }, { createGithubClient }, { createGithubConnector, parseGithubConfig }, { createSalesforceClient }, { createSalesforceConnector, parseSalesforceConfig }, { createBoxTokenRefresher }, { createBoxClient }, { createBoxConnector }, { createZendeskClient }, { createZendeskConnector, parseZendeskConfig }, { syncConnection }, { createPostgresConnectionsRepository }, { createPostgresConnectionItems }, { createPostgresDocumentReaders }, { createPostgresWebhookEndpointsRepository }, { enqueueWebhookDelivery }, { createId }] =
      await Promise.all([
        import('./server/connectors/credential-vault.js'),
        import('./server/connectors/oauth-token-service.js'),
        import('./server/connectors/google-token-refresher.js'),
        import('./server/connectors/google-drive-client.js'),
        import('./server/connectors/google-drive-connector.js'),
        import('./server/connectors/notion-client.js'),
        import('./server/connectors/notion-connector.js'),
        import('./server/connectors/microsoft365-token-refresher.js'),
        import('./server/connectors/microsoft365-client.js'),
        import('./server/connectors/microsoft365-connector.js'),
        import('./server/connectors/s3-client.js'),
        import('./server/connectors/s3-connector.js'),
        import('./server/connectors/web-crawler-connector.js'),
        import('./server/connectors/web-page-fetcher.js'),
        import('./server/connectors/slack-connector.js'),
        import('./server/connectors/slack-client.js'),
        import('./server/connectors/atlassian-token-refresher.js'),
        import('./server/connectors/confluence-client.js'),
        import('./server/connectors/confluence-connector.js'),
        import('./server/connectors/jira-client.js'),
        import('./server/connectors/jira-connector.js'),
        import('./server/connectors/dropbox-token-refresher.js'),
        import('./server/connectors/dropbox-client.js'),
        import('./server/connectors/dropbox-connector.js'),
        import('./server/connectors/gmail-client.js'),
        import('./server/connectors/gmail-connector.js'),
        import('./server/connectors/github-client.js'),
        import('./server/connectors/github-connector.js'),
        import('./server/connectors/salesforce-client.js'),
        import('./server/connectors/salesforce-connector.js'),
        import('./server/connectors/box-token-refresher.js'),
        import('./server/connectors/box-client.js'),
        import('./server/connectors/box-connector.js'),
        import('./server/connectors/zendesk-client.js'),
        import('./server/connectors/zendesk-connector.js'),
        import('./server/connectors/connector-sync.js'),
        import('./server/store/connections-store-pg.js'),
        import('./server/store/connection-items.js'),
        import('./server/store/document-readers.js'),
        import('./server/store/webhook-endpoints-store-pg.js'),
        import('./server/webhooks/webhook-enqueuer.js'),
        import('@paralleldrive/cuid2'),
      ]);
    // M16: the vault is OPTIONAL — built only when a key is configured; credential-
    // bearing providers fail-closed at sync time without it, web needs none.
    const vault = vaultKey != null && vaultKey !== '' ? createCredentialVault(vaultKey) : undefined;
    // Each provider's refresh-backed token service is built only when its own
    // OAuth app credentials are present (inline checks narrow the env strings).
    const gTokenService =
      gClientId != null && gClientId !== '' && gClientSecret != null && gClientSecret !== ''
        ? createOAuthTokenService({
            refresher: createGoogleTokenRefresher({ clientId: gClientId, clientSecret: gClientSecret }),
          })
        : undefined;
    const mTokenService =
      mClientId != null && mClientId !== '' && mClientSecret != null && mClientSecret !== ''
        ? createOAuthTokenService({
            refresher: createMicrosoft365TokenRefresher({ clientId: mClientId, clientSecret: mClientSecret }),
          })
        : undefined;
    // M18: ONE Atlassian rotating-refresh service shared by confluence + jira.
    const aTokenService =
      aClientId != null && aClientId !== '' && aClientSecret != null && aClientSecret !== ''
        ? createOAuthTokenService({
            refresher: createAtlassianTokenRefresher({ clientId: aClientId, clientSecret: aClientSecret }),
          })
        : undefined;
    // ROADMAP-v4 M0: Dropbox's own OAuth2-refresh service (long-lived, non-rotating refresh_token).
    const dTokenService =
      dClientId != null && dClientId !== '' && dClientSecret != null && dClientSecret !== ''
        ? createOAuthTokenService({
            refresher: createDropboxTokenRefresher({ clientId: dClientId, clientSecret: dClientSecret }),
          })
        : undefined;
    // ROADMAP-v4 M4: Box's own rotating-refresh service (the shared service persists the rotated token).
    const bxTokenService =
      bxClientId != null && bxClientId !== '' && bxClientSecret != null && bxClientSecret !== ''
        ? createOAuthTokenService({
            refresher: createBoxTokenRefresher({ clientId: bxClientId, clientSecret: bxClientSecret }),
          })
        : undefined;
    const connectionsRepo = createPostgresConnectionsRepository(pool);
    // M12 (review M12-WIRE-03): connector-driven version bumps emit the same
    // signed document.version_created webhook as the HTTP ingest path.
    const webhookRepo = createPostgresWebhookEndpointsRepository(pool);
    const emitVersionCreated = async (a: {
      workspaceId: string; documentId: string; collection: string; version: number;
    }): Promise<void> => {
      try {
        await enqueueWebhookDelivery({
          queue, repo: webhookRepo, workspaceId: a.workspaceId,
          eventType: 'document.version_created',
          data: { document_id: a.documentId, collection: a.collection, version: a.version, occurred_at: new Date().toISOString() },
          payloadIdGen: () => `evt_${createId()}`,
        });
      } catch {
        // best-effort delivery (per ADR D3); a webhook failure never fails the sync.
      }
    };
    // M13/M14/M15: dispatch the Connector by provider_id via the pure, unit-tested
    // factory. OAuth builders receive a resolved access token; the s3 builder
    // receives the raw decrypted credential JSON (parsed + validated into an S3 config).
    // M16: ONE SSRF-pinned raw-fetch transport genuinely shared by the page fetcher
    // AND the robots checker (the same undici Agent — one IP-pinning transport).
    const webRawFetch = createUndiciRawFetch();
    const connectorFactory = buildConnectorFactory({
      'google-drive': (t) => createGoogleDriveConnector(createGoogleDriveClient(t)),
      notion: (t) => createNotionConnector(createNotionClient(t)),
      'microsoft-365': (t) => createMicrosoft365Connector(createMicrosoft365Client(t)),
      s3: (cred) => createS3Connector(createS3Client(parseS3Config(cred))),
      web: (cfg) =>
        createWebCrawlerConnector(parseWebConfig(cfg), {
          fetcher: createUndiciPageFetcher(webRawFetch),
          // The robots UA token must equal the wire UA (one constant, no drift).
          robotsFor: (origin) => createRobotsChecker(origin, WEB_USER_AGENT, { rawFetch: webRawFetch }),
          onSkip: (e) => log.info('connector.web.page_skipped', e),
        }),
      // M17: slack receives the resolved (never-refreshing) bot token; per-channel
      // skips are logged for auditability.
      slack: (token) =>
        createSlackConnector(createSlackClient(token), {
          authors: keepsAuthors(process.env),
          onSkip: (e) => log.info('connector.slack.channel_skipped', e),
        }),
      // M18: confluence + jira receive the resolved Atlassian access token; each client
      // lazily resolves + caches the cloudId from that token (ADR-5).
      confluence: (token) => createConfluenceConnector(createConfluenceClient(token)),
      jira: (token) => createJiraConnector(createJiraClient(token)),
      // ROADMAP-v4 M0: dropbox receives the resolved OAuth access token.
      dropbox: (token) => createDropboxConnector(createDropboxClient({ accessToken: token })),
      // ROADMAP-v4 M1: gmail receives the resolved Google OAuth access token (reuses the Google app).
      gmail: (token) => createGmailConnector(createGmailClient(token)),
      // ROADMAP-v4 M4: box receives the resolved OAuth access token (rotating refresh).
      box: (token) => createBoxConnector(createBoxClient({ accessToken: token })),
      // ROADMAP-v4 M5: zendesk receives the raw decrypted config JSON (api-key axis, like github).
      zendesk: (cred) => {
        const cfg = parseZendeskConfig(cred);
        return createZendeskConnector(createZendeskClient(cfg));
      },
      // ROADMAP-v4 M2: github receives the raw decrypted config JSON (api-key axis, like s3).
      github: (cred) => {
        const cfg = parseGithubConfig(cred);
        return createGithubConnector(createGithubClient({ token: cfg.token }), cfg.repos);
      },
      // ROADMAP-v4 M3: salesforce receives the raw config JSON; the client self-refreshes with env creds.
      salesforce: (cred) => {
        const cfg = parseSalesforceConfig(cred);
        return createSalesforceConnector(
          createSalesforceClient({ ...cfg, clientId: sfClientId, clientSecret: sfClientSecret }),
          cfg,
        );
      },
    });
    // M14 (ADR-3): per-provider token service — each provider uses its own Entra/
    // Google refresher when wired; notion (never-refreshing) uses whichever exists.
    // M18: confluence + jira share the ONE Atlassian rotating-refresh service.
    const tokenServiceFor = buildTokenServiceFor({
      ...(gTokenService !== undefined ? { google: gTokenService } : {}),
      ...(mTokenService !== undefined ? { microsoft: mTokenService } : {}),
      ...(aTokenService !== undefined ? { atlassian: aTokenService } : {}),
      ...(dTokenService !== undefined ? { dropbox: dTokenService } : {}),
      ...(bxTokenService !== undefined ? { box: bxTokenService } : {}),
    });
    connectorSync = (payload): Promise<void> =>
      syncConnection(
        {
          connectionsRepo, items: createPostgresConnectionItems(pool, payload.workspace_id),
          documentReaders: createPostgresDocumentReaders(pool, payload.workspace_id), documentsRepo: docsRepo, queue, vault,
          tokenService: tokenServiceFor, emitVersionCreated, connectorFactory, authors: keepsAuthors(process.env),
        },
        payload.workspace_id,
        payload.connection_id,
        { onlyFailed: payload.only_failed === true },
      ).then(() => undefined);
  }

  // ROADMAP-v8 M4: pass the per-job handler factory + the configurable batchSize. The factory makes
  // concurrent extraction usage-sink-safe; batchSize defaults to 1 (sequential — no behavior change).
  const ingestBatchSize = parseBatchSize(deps.env['LOOPRAG_INGEST_BATCH_SIZE']);
  // #243: webhook delivery and orphan recovery span every workspace, so they run here, on
  // the raw pool connected as rag_worker, and not in the API process.
  const { startWebhookBackgroundWork } = await import('./server/webhooks/webhook-background.js');
  const webhookLogger = {
    info: (msg: string): void => log.info(msg),
    warn: (msg: string): void => log.warn(msg),
    error: (msg: string): void => log.error(msg),
  };
  const metricsPort = metricsPortFrom(deps.env);
  await setupWorker({
    pool,
    queue,
    handler,
    handlerFactory: buildIngestHandler,
    batchSize: ingestBatchSize,
    concurrency: parseIngestConcurrency(deps.env['LOOPRAG_INGEST_CONCURRENCY']),
    // One document for each engine: a second one would only wait for it.
    scanConcurrency: ocrEngineLimit(),
    logger,
    ...(connectorSync !== undefined ? { connectorSync } : {}),
    wikiRelink: (job) => relinkPages({ pages: createWikiPagesReader(pool), repository: docsRepo, queue }, job),
    startWebhooks: () => startWebhookBackgroundWork({ pool, queue, env: deps.env, logger: webhookLogger }),
    startIngestRecovery: () =>
      startIngestRecovery({
        pool,
        queue,
        info: (message) => log.info(`[worker] ${message}`),
        warn: (message) => log.warn(`[worker] ${message}`),
      }),
    startMaintenance: () =>
      startMaintenance({
        pool,
        originalStorage: originalStorage ?? createWaitingStorage(pool),
        connectorQueue: connectorSync === undefined ? undefined : queue,
        info: (message) => log.info(`[worker] ${message}`),
        warn: (message) => log.warn(`[worker] ${message}`),
      }),
    ...(metricsPort === undefined
      ? {}
      : {
          startMetrics: () => {
            const warn = (message: string): void => log.warn(`[worker] ${message}`);
            return serveMetrics(createServiceMetrics({ pool, workspaces: true, warn }), { port: metricsPort, warn });
          },
        }),
    startHeartbeat: () =>
      startWorkerHeartbeat({
        file: workerHeartbeatFile(deps.env),
        ping: () => pool.query('SELECT 1'),
        warn: (message) => log.warn(`[worker] ${message}`),
      }),
  });
  log.info('[worker] looprag-api worker started; awaiting ingest_document jobs');
}

// Boot — only executed when this file is the entry point (`pnpm worker`,
// `tsx src/worker.ts`, or `node --import tsx src/worker.ts`).
// NOT executed when this file is imported by tests.
//
// F-arch-12 honesty note: the `import.meta.url === file://...` idiom is
// fragile under symlinks / pnpm shims / tsx loader path normalisation.
// The fragility is bounded by extracting all orchestration into
// `bootWorker` above (which has unit-test coverage); only the
// entry-point detection itself lives in this guard. If a future Node
// runtime ships `import.meta.main` (currently TC39 stage 2), migrate
// here.
if (import.meta.url === `file://${process.argv[1] ?? ''}`) {
  process.on('unhandledRejection', outliveLostConnection((message) => console.error(`[worker] ${message}`)));
  void bootWorker({ env: process.env }).catch((err) => {
    console.error('[worker] fatal boot error:', err);
    endProcess(1);
  });
}
/* eslint-enable no-console */
