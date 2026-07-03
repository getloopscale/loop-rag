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
 * Map a document status transition to the webhook event types it produces.
 *
 * `document.status_changed` fires on EVERY transition (retained for backward
 * compatibility). M11 (ADR D3) ADDS granular `<resource>.<past-tense>` events:
 * a transition into `ready` also emits `document.ready`; into `failed` also
 * emits `document.failed`. Returning a list keeps the two axes independent —
 * a subscriber on the coarse event and one on the granular event both fire.
 */
export function statusTransitionToEventTypes(
  from: string,
  to: string,
): readonly ('document.status_changed' | 'document.ready' | 'document.failed')[] {
  if (!(from && to && from !== to)) return [];
  const events: ('document.status_changed' | 'document.ready' | 'document.failed')[] = [
    'document.status_changed',
  ];
  if (to === 'ready') events.push('document.ready');
  else if (to === 'failed') events.push('document.failed');
  return events;
}

export function createWebhookDeliveryWriter(
  deps: CreateWebhookDeliveryWriterDeps,
): WebhookDeliveryWriter {
  const logger = deps.logger ?? console;
  const idGen = deps.payloadIdGen ?? (() => `evt_${createId()}`);

  return {
    async recordStatusTransition(args) {
      const eventTypes = statusTransitionToEventTypes(args.from, args.to);
      if (eventTypes.length === 0) return;

      const occurredAt = args.at.toISOString();
      for (const eventType of eventTypes) {
        // M11 (ADR D3): status_changed carries the old/new status; the granular
        // ready/failed events carry only the lifecycle-shaped data.
        const data =
          eventType === 'document.status_changed'
            ? {
                document_id: args.doc_id,
                collection: '', // Worker doesn't carry collection name — filled by handler context
                old_status: args.from as 'pending',
                new_status: args.to as 'processing',
                occurred_at: occurredAt,
              }
            : {
                document_id: args.doc_id,
                collection: '',
                occurred_at: occurredAt,
              };
        try {
          await enqueueWebhookDelivery({
            queue: deps.queue,
            repo: deps.repo,
            workspaceId: args.workspace_id,
            eventType,
            data,
            payloadIdGen: idGen,
            logger,
          });
        } catch (err) {
          // Best-effort: enqueue failure MUST NOT fail the worker stage
          // (per ADR D3 — emission is fire-and-forget from the worker's POV)
          logger.warn(
            `[webhook-delivery-writer] enqueue failed for doc=${args.doc_id} ${eventType} ${args.from}→${args.to}: ${(err as Error).message}`,
          );
        }
      }
    },
  };
}
