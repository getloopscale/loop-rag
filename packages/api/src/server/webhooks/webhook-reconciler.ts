/**
 * r6-api-webhook-outbox — webhook delivery reconciler (H1 fix).
 *
 * Closes the crash window in `webhook-enqueuer.ts`: `recordDelivery` (PG insert)
 * and `queue.send` (enqueue) are two non-atomic operations, so a crash/queue
 * failure between them strands the `webhook_deliveries` row with no job. The
 * `webhook_deliveries` table IS the durable outbox row; this periodic reconciler
 * claims orphaned rows (no terminal state, never enqueued, older than a
 * threshold) and re-enqueues them idempotently.
 *
 * Idempotency (ADR D2): every re-enqueue uses pg-boss `singletonKey=delivery_id`,
 * so a race between the original send and the reconciler collapses to one active
 * job. Concurrency (ADR D3): the claim uses `FOR UPDATE SKIP LOCKED` so multiple
 * reconcilers claim disjoint batches. At-least-once is the webhook contract —
 * consumers dedup on `event_id`.
 *
 * @see knowledge-base/discoveries/blueprints/r6-api-webhook-outbox-blueprint.md
 * @see knowledge-base/plans/r6-api-webhook-outbox-plan.md (T4.1, T5.1)
 */
import type PgBoss from 'pg-boss';

import {
  JOB_NAMES,
  WEBHOOK_DELIVERY_SEND_OPTIONS,
  WEBHOOK_DELIVERY_SINGLETON_SECONDS,
} from '../queue/queue.js';
import type { WebhookEndpointsRepository } from '../store/webhook-endpoints-store.js';

export interface ReconcileDeps {
  readonly repo: Pick<WebhookEndpointsRepository, 'claimOrphanedDeliveries' | 'stampEnqueued'>;
  readonly queue: Pick<PgBoss, 'send'>;
  /** Max rows claimed per tick (bounds scan + re-enqueue work). */
  readonly batchLimit: number;
  /** A row is an orphan only once it is older than this (ms) — gives the original send time to land. */
  readonly orphanAgeMs: number;
  /** Injectable clock for deterministic tests. */
  readonly now?: () => Date;
  readonly logger?: Pick<Console, 'warn' | 'info'> | undefined;
}

export interface ReconcileResult {
  readonly claimed: number;
  readonly reEnqueued: number;
}

/**
 * Run one reconcile pass: claim orphaned deliveries, re-enqueue each (idempotent
 * via singletonKey), stamp `enqueued_at` after a successful send. Best-effort
 * per row — one failure is logged and the loop continues; a failed row stays an
 * orphan for the next tick.
 */
export async function runReconcileOnce(deps: ReconcileDeps): Promise<ReconcileResult> {
  const now = deps.now ?? (() => new Date());
  const logger = deps.logger ?? console;
  const olderThan = new Date(now().getTime() - deps.orphanAgeMs);

  const orphans = await deps.repo.claimOrphanedDeliveries({
    limit: deps.batchLimit,
    olderThan,
  });

  let reEnqueued = 0;
  for (const orphan of orphans) {
    try {
      await deps.queue.send(
        JOB_NAMES.WEBHOOK_DELIVERY,
        { delivery_id: orphan.id, endpoint_id: orphan.endpoint_id, payload: orphan.payload },
        {
          ...WEBHOOK_DELIVERY_SEND_OPTIONS,
          singletonKey: orphan.id,
          singletonSeconds: WEBHOOK_DELIVERY_SINGLETON_SECONDS,
        },
      );
      await deps.repo.stampEnqueued(orphan.id, now());
      reEnqueued += 1;
    } catch (err) {
      // Best-effort: leave the row un-stamped so the next tick retries.
      logger.warn(
        `[webhook-reconciler] re-enqueue failed for delivery=${orphan.id}: ${(err as Error).message}`,
      );
    }
  }

  if (orphans.length > 0) {
    logger.info?.(
      `[webhook-reconciler] claimed=${orphans.length} reEnqueued=${reEnqueued}`,
    );
  }
  return { claimed: orphans.length, reEnqueued };
}

/** A large import writes many events at once, and one batch for each tick would deliver them hours later. */
async function runReconcileUntilEmpty(deps: ReconcileDeps, stopped: () => boolean): Promise<void> {
  for (;;) {
    const { reEnqueued } = await runReconcileOnce(deps);
    // A batch with a failure waits for the next tick, or it would try the same row without end.
    if (reEnqueued < deps.batchLimit || stopped()) return;
  }
}

export interface ReconcilerHandle {
  readonly stop: () => void;
}

/**
 * Start the reconciler on a fixed interval. A reentrancy guard skips a tick that
 * fires while a previous pass is still running (a slow reconcile must not stack).
 * Returns a handle whose `stop()` clears the interval — wired into graceful drain
 * BEFORE `queue.stop` so no re-enqueue races a stopping queue.
 */
export function startReconciler(deps: ReconcileDeps, intervalMs: number): ReconcilerHandle {
  let running = false;
  let stopped = false;
  const timer = setInterval(() => {
    if (running) return; // reentrancy guard
    running = true;
    void runReconcileUntilEmpty(deps, () => stopped)
      .catch((err: unknown) => {
        (deps.logger ?? console).warn(
          `[webhook-reconciler] tick failed: ${(err as Error).message}`,
        );
      })
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  // Do not keep the event loop alive solely for the reconciler.
  timer.unref?.();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
