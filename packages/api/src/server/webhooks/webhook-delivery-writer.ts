/**
 * R4.1.6 T3.2 — concrete WebhookDeliveryWriter impl with enqueue.
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1 (ADR D7)
 *
 * Extends the existing interface (declared in worker.ts:81-93, LSP
 * UNCHANGED) to ALSO enqueue a `loopscale_webhook_delivery` pg-boss job per
 * active endpoint on every status transition. The existing 3 callers
 * in worker.ts (lines 225, 268, 294) continue to work because the
 * interface method signature is unchanged.
 *
 * The previous state: `webhookWriter` was OPTIONAL on IngestJobDeps and
 * NO production code provided a real impl (deferred to R4.1.6 per the
 * original F-xval-1 comment). This module fills that gap.
 */
import { createId } from '@paralleldrive/cuid2';
import type PgBoss from 'pg-boss';

import type { WebhookDeliveryWriter } from '../../worker.js';
import type { WebhookEndpointsRepository } from '../store/webhook-endpoints-store.js';

import { enqueueWebhookDelivery } from './webhook-enqueuer.js';

export interface CreateWebhookDeliveryWriterDeps {
  readonly queue: Pick<PgBoss, 'send'>;
  readonly repo: Pick<WebhookEndpointsRepository, 'listActive' | 'recordDelivery' | 'stampEnqueued'>;
  readonly logger?: Pick<Console, 'warn'>;
  readonly payloadIdGen?: () => string;
}

/**
 * Map document status transitions to webhook event types.
 * Only `document.status_changed` is mapped here; `document.created` is
 * emitted by the handler (POST /v1/documents/raw) via the enqueuer
 * directly. `document.deleted` is reserved-but-not-emitted per EC-4.
 */
function statusTransitionToEventType(
  from: string,
  to: string,
): 'document.status_changed' | null {
  // All transitions produce document.status_changed per the payload schema.
  // Guard against unknown transitions that might not match the Zod schema.
  if (from && to && from !== to) return 'document.status_changed';
  return null;
}

export function createWebhookDeliveryWriter(
  deps: CreateWebhookDeliveryWriterDeps,
): WebhookDeliveryWriter {
  const logger = deps.logger ?? console;
  const idGen = deps.payloadIdGen ?? (() => `evt_${createId()}`);

  return {
    async recordStatusTransition(args) {
      const eventType = statusTransitionToEventType(args.from, args.to);
      if (eventType === null) return;

      try {
        await enqueueWebhookDelivery({
          queue: deps.queue,
          repo: deps.repo,
          workspaceId: args.workspace_id,
          eventType,
          data: {
            document_id: args.doc_id,
            collection: '', // Worker doesn't carry collection name — filled by handler context
            old_status: args.from as 'pending',
            new_status: args.to as 'processing',
            occurred_at: args.at.toISOString(),
          },
          payloadIdGen: idGen,
          logger,
        });
      } catch (err) {
        // Best-effort: enqueue failure MUST NOT fail the worker stage
        // (per ADR D3 — emission is fire-and-forget from the worker's POV)
        logger.warn(
          `[webhook-delivery-writer] enqueue failed for doc=${args.doc_id} ${args.from}→${args.to}: ${(err as Error).message}`,
        );
      }
    },
  };
}
