/**
 * R4.1.6 T3.1 — webhook delivery worker handler (pg-boss `boss.work` callback).
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1
 *
 * Composes T1.1 signing + T1.3 sender + T2.x repo + Clock per ADR D6.
 * Retriability classification (per blueprint Q8 + ADR D2):
 *  - 2xx → markDelivered + return (pg-boss marks job complete)
 *  - 4xx + 3xx → markFailed + throw NonRetriableError (job → DLQ immediately
 *    on first failure; consumer bug, no point retrying)
 *  - 5xx + network + timeout → markFailed + throw plain Error (pg-boss applies
 *    WEBHOOK_DELIVERY_SEND_OPTIONS retry policy: retryLimit 5, retryBackoff)
 *
 * EC-7 absorbed: when repo.getInternalById returns null (endpoint cascade-
 * deleted between enqueue and dispatch), throw NonRetriableError to drop the
 * orphaned job — no point retrying against a vanished endpoint.
 */
import type { WebhookPayload } from 'looprag-contract/webhook';
import type PgBoss from 'pg-boss';


import type { WebhookEndpointsRepository } from '../store/webhook-endpoints-store.js';
import { assertPublicUrl, UrlSafetyError } from '../webhooks/url-safety.js';

import type { Clock, WebhookSender } from './webhook-sender.js';
import type { signWebhookBody} from './webhook-signing.js';
import { type VerifyResult } from './webhook-signing.js';

const SIGNATURE_HEADER = 'x-loopscale-webhook-signature';
const CONTENT_TYPE_HEADER = 'content-type';
const CONTENT_TYPE_JSON = 'application/json';

export interface WebhookDeliveryJobData {
  readonly delivery_id: string;
  readonly endpoint_id: string;
  readonly payload: WebhookPayload;
}

export interface DeliveryHandlerDeps {
  readonly repo: Pick<
    WebhookEndpointsRepository,
    'getInternalById' | 'markDelivered' | 'markFailed'
  >;
  readonly sender: WebhookSender;
  readonly signer: {
    signWebhookBody: typeof signWebhookBody;
    verifyWebhookSignature: (
      secret: string,
      body: Buffer,
      header: string,
      now: number,
    ) => VerifyResult;
  };
  readonly clock: Clock;
  readonly logger?: Pick<Console, 'warn' | 'error'>;
  /**
   * F#14 (code review 2026-06-13): SSRF guard for the endpoint URL, run
   * BEFORE the worker fetches it. Default reuses `assertPublicUrl` (the same
   * guard that protects POST /v1/documents/url). Injectable so unit tests of
   * delivery logic can pass through, and so operators can pin DNS.
   */
  readonly assertUrlSafe?: (url: string) => Promise<void>;
}

/** Default SSRF guard — reuses the document-ingest url-safety check. */
const defaultAssertUrlSafe = async (url: string): Promise<void> => {
  await assertPublicUrl(url);
};

/**
 * Non-retriable error — pg-boss should NOT retry; job goes to DLQ on first
 * occurrence. pg-boss v10 has no first-class NonRetriableError; convention
 * here is a custom Error subclass that operators recognize in logs.
 */
class NonRetriableDeliveryError extends Error {
  override readonly name = 'NonRetriableDeliveryError';
}

export function createWebhookDeliveryHandler(deps: DeliveryHandlerDeps) {
  const logger = deps.logger ?? console;

  return async function handler(jobs: PgBoss.Job<WebhookDeliveryJobData>[]): Promise<void> {
    for (const job of jobs) {
      try {
        await handleOne(deps, logger, job);
      } catch (err) {
        if (err instanceof NonRetriableDeliveryError) {
          // T1.5 fix: pg-boss v10 retries on any thrown error regardless of
          // error type. Catching NonRetriableDeliveryError here and returning
          // normally causes pg-boss to mark the job as completed (no retry).
          // The failure is already recorded via markFailed in handleOne.
          logger.warn(`[webhook-delivery-worker] non-retriable: ${err.message}`);
          continue;
        }
        // Retriable errors (5xx, network) — re-throw so pg-boss retries.
        throw err;
      }
    }
  };
}

async function handleOne(
  deps: DeliveryHandlerDeps,
  logger: Pick<Console, 'warn' | 'error'>,
  job: PgBoss.Job<WebhookDeliveryJobData>,
): Promise<void> {
  const { delivery_id, endpoint_id, payload } = job.data;
  // F#16 (code review 2026-06-13): attempt_count = pg-boss retryCount + 1
  // (retryCount is 0 on first attempt). server.ts registers the worker with
  // includeMetadata:true so the job carries retryCount; absent it (older
  // call sites / unit tests) we degrade to attempt 1.
  const attempt_count = ((job as { retryCount?: number }).retryCount ?? 0) + 1;
  const assertUrlSafe = deps.assertUrlSafe ?? defaultAssertUrlSafe;

  // EC-7: endpoint may have been cascade-deleted between enqueue and dispatch.
  const endpoint = await deps.repo.getInternalById(endpoint_id);
  if (endpoint === null) {
    throw new NonRetriableDeliveryError(
      `endpoint ${endpoint_id} no longer exists (cascade-deleted); dropping job ${job.id}`,
    );
  }

  // F#14: SSRF guard BEFORE fetch — a tenant-registered URL pointing at
  // private/loopback/metadata space (e.g. 169.254.169.254) must be refused.
  // A private URL will not become public on retry → NON-retriable (→ DLQ).
  try {
    await assertUrlSafe(endpoint.url);
  } catch (err) {
    if (err instanceof UrlSafetyError) {
      await safeMarkFailed(deps.repo, logger, delivery_id, { at: new Date(), attempt_count });
      throw new NonRetriableDeliveryError(
        `delivery ${delivery_id} blocked: endpoint url is unsafe (${err.reason})`,
      );
    }
    throw err;
  }

  const bodyStr = JSON.stringify(payload);
  const bodyBuf = Buffer.from(bodyStr, 'utf8');
  const ts = deps.clock.now();
  const signature = deps.signer.signWebhookBody(endpoint.secret, bodyBuf, ts);

  let response: { status: number };
  try {
    response = await deps.sender.send({
      url: endpoint.url,
      body: bodyStr,
      headers: {
        [CONTENT_TYPE_HEADER]: CONTENT_TYPE_JSON,
        [SIGNATURE_HEADER]: signature,
      },
    });
  } catch (err) {
    // Network / timeout / abort — RETRIABLE per blueprint Q8.
    await safeMarkFailed(deps.repo, logger, delivery_id, {
      at: new Date(),
      attempt_count,
    });
    throw err;
  }

  if (response.status >= 200 && response.status < 300) {
    const ok = await deps.repo.markDelivered(delivery_id, new Date());
    if (!ok) {
      logger.warn(
        `[webhook-delivery-worker] markDelivered returned false for delivery=${delivery_id}; row absent`,
      );
    }
    return;
  }

  // Non-2xx — classify retriability. attempt_count derived from pg-boss
  // retryCount (F#16) so the audit log preserves retry history.
  await safeMarkFailed(deps.repo, logger, delivery_id, {
    at: new Date(),
    attempt_count,
  });

  // 4xx + 3xx → non-retriable (3xx because sender uses redirect:'manual'
  // per EC-5; receiver returning 3xx is unexpected, not a routing
  // instruction). 5xx → retriable.
  if (response.status >= 300 && response.status < 500) {
    throw new NonRetriableDeliveryError(
      `delivery ${delivery_id} failed with non-retriable status ${response.status}`,
    );
  }
  throw new Error(
    `delivery ${delivery_id} failed with retriable status ${response.status}`,
  );
}

async function safeMarkFailed(
  repo: Pick<WebhookEndpointsRepository, 'markFailed'>,
  logger: Pick<Console, 'warn'>,
  deliveryId: string,
  input: { at: Date; attempt_count: number },
): Promise<void> {
  try {
    await repo.markFailed(deliveryId, input);
  } catch (err) {
    logger.warn(
      `[webhook-delivery-worker] markFailed failed for delivery=${deliveryId}: ${(err as Error).message}`,
    );
    // Best-effort — never re-throw from the failure-path.
  }
}

