/**
 * R4.1.6 T1.4 — webhook delivery enqueuer (best-effort fan-out helper).
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1 (ADR D3)
 *
 * Consumed by:
 * - Collections handlers (T5.1): emit `collection.*` after resource mutation
 * - The re-ingest of a document: emit `document.version_created`. A trigger writes its other events
 *
 * Per ADR D3 (polling-based emission): writes `webhook_deliveries` row
 * and enqueues a `loopscale_webhook_delivery` pg-boss job per active endpoint.
 * BEST-EFFORT: a failure on one endpoint is LOGGED but does NOT halt the
 * fan-out OR re-throw to the caller (caller decided to emit; queue/repo
 * hiccups are operational concerns, not handler errors).
 *
 * Payload validates ONCE upfront via lib's WebhookPayloadSchema — invalid
 * data (e.g., EC-6 Date instead of ISO string) throws BEFORE any side effect.
 */
import { WebhookPayloadSchema, type WebhookPayload } from 'looprag-contract/webhook';
import type PgBoss from 'pg-boss';


import {
  JOB_NAMES,
  WEBHOOK_DELIVERY_SEND_OPTIONS,
  WEBHOOK_DELIVERY_SINGLETON_SECONDS,
} from '../queue/queue.js';
import type { WebhookEndpointsRepository } from '../store/webhook-endpoints-store.js';

export interface EnqueueWebhookDeliveryDeps {
  readonly queue: Pick<PgBoss, 'send'>;
  readonly repo: Pick<WebhookEndpointsRepository, 'listActive' | 'recordDelivery' | 'stampEnqueued'>;
  /** r4-api-workspace-isolation — only same-workspace endpoints receive events. */
  readonly workspaceId: string;
  readonly eventType: WebhookPayload['event_type'];
  readonly data: WebhookPayload['data'];
  readonly payloadIdGen: () => string;
  readonly logger?: Pick<Console, 'warn'> | undefined;
  /** r6-api-webhook-outbox — injectable clock for deterministic stamp tests. */
  readonly now?: () => Date;
}

export async function enqueueWebhookDelivery(deps: EnqueueWebhookDeliveryDeps): Promise<void> {
  const logger = deps.logger ?? console;

  // Validate payload upfront — fail FAST before any side effect.
  // EC-6 absorbed: Zod rejects Date object for occurred_at (requires ISO string).
  const payload = WebhookPayloadSchema.parse({
    event_id: deps.payloadIdGen(),
    event_type: deps.eventType,
    data: deps.data,
  });

  const endpoints = await deps.repo.listActive(deps.workspaceId);
  for (const endpoint of endpoints) {
    // F-arch-1 fix: capture delivery_id from recordDelivery and pass it
    // in the job data so the delivery worker can markDelivered/markFailed.
    let deliveryId: string | undefined;
    try {
      const result = await deps.repo.recordDelivery({
        endpoint_id: endpoint.id,
        event_type: payload.event_type,
        payload: payload,
      });
      deliveryId = result.id;
    } catch (err) {
      logger.warn(
        `[webhook-enqueuer] recordDelivery failed for endpoint=${endpoint.id} event=${payload.event_type}: ${(err as Error).message}`,
      );
      // T1.5 fix: skip enqueue when recordDelivery fails — a job with empty
      // delivery_id corrupts the audit trail and the delivery worker cannot
      // mark it delivered/failed. Best-effort continues to next endpoint.
      continue;
    }
    try {
      // r6-api-webhook-outbox (ADR D2): singletonKey=delivery_id makes the
      // enqueue idempotent — if the reconciler races this send for the same
      // delivery, pg-boss dedups to one active job.
      await deps.queue.send(
        JOB_NAMES.WEBHOOK_DELIVERY,
        { delivery_id: deliveryId, endpoint_id: endpoint.id, payload },
        {
          ...WEBHOOK_DELIVERY_SEND_OPTIONS,
          singletonKey: deliveryId,
          singletonSeconds: WEBHOOK_DELIVERY_SINGLETON_SECONDS,
        },
      );
      // r6-api-webhook-outbox: stamp enqueued_at ONLY after a successful send so
      // the reconciler scan skips this row. A send failure (caught below) leaves
      // enqueued_at NULL → the reconciler recovers it next tick (closes H1).
      try {
        await deps.repo.stampEnqueued(deliveryId, (deps.now ?? (() => new Date()))());
      } catch (stampErr) {
        // Best-effort: an un-stamped-but-sent row is at worst re-enqueued once
        // by the reconciler; singletonKey dedups, at-least-once is preserved.
        logger.warn(
          `[webhook-enqueuer] stampEnqueued failed for delivery=${deliveryId}: ${(stampErr as Error).message}`,
        );
      }
    } catch (err) {
      logger.warn(
        `[webhook-enqueuer] boss.send failed for endpoint=${endpoint.id} event=${payload.event_type}: ${(err as Error).message}`,
      );
      // Best-effort — continue to next endpoint. Row stays orphan (enqueued_at
      // NULL) for the reconciler to recover.
    }
  }
}
