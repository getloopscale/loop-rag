/**
 * The tenant-spanning half of webhooks: the delivery consumer and the orphan reconciler (#243).
 *
 * Both serve every workspace at once, so they cannot run on the workspace-scoped pool the
 * request path uses: outside a request there is no scope, and that pool refuses the statement
 * with `WorkspaceScopeError` before it reaches Postgres. Handing them a raw pool connected as
 * the request role would not help either, since the fail-closed policies of migration 0027
 * return zero rows to it and the recovery would silently do nothing. The one role the policies
 * let cross workspaces is `rag_worker`, which is what the worker process connects as, so the
 * worker is the only caller of this module.
 */
import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';

import { JOB_NAMES } from '../queue/queue.js';
import { createPostgresWebhookEndpointsRepository } from '../store/webhook-endpoints-store-pg.js';

import { createWebhookDeliveryHandler } from './webhook-delivery-worker.js';
import { startReconciler, type ReconcilerHandle } from './webhook-reconciler.js';
import { createHttpWebhookSender, realClock } from './webhook-sender.js';
import { signWebhookBody, verifyWebhookSignature } from './webhook-signing.js';

export interface WebhookBackgroundDeps {
  /** The UNSCOPED pool, connected as `rag_worker`. */
  readonly pool: Pool;
  readonly queue: PgBoss;
  readonly env: NodeJS.ProcessEnv;
  readonly logger: Pick<Console, 'warn' | 'info' | 'error'>;
}

/**
 * The events of a document only leave through the reconciler, so this is how long they wait (#350).
 * An event that is also being sent is not sent twice: both use the delivery as the key of the job.
 */
const DEFAULT_RECONCILE_MS = 5_000;
const DEFAULT_ORPHAN_AGE_MS = 5_000;

/**
 * Registers the `webhook_delivery` consumer and starts the reconciler. The returned handle
 * stops the reconciler; drain it before `queue.stop` so no re-enqueue races a stopping queue.
 */
export async function startWebhookBackgroundWork(deps: WebhookBackgroundDeps): Promise<ReconcilerHandle> {
  const repo = createPostgresWebhookEndpointsRepository(deps.pool);
  const handler = createWebhookDeliveryHandler({
    repo,
    sender: createHttpWebhookSender({ fetch: globalThis.fetch }),
    signer: { signWebhookBody, verifyWebhookSignature },
    clock: realClock,
    logger: deps.logger,
  });
  await deps.queue.work(
    JOB_NAMES.WEBHOOK_DELIVERY,
    // F#16: includeMetadata exposes job.retryCount so the delivery worker records an
    // accurate attempt_count on each retry.
    { pollingIntervalSeconds: 2, includeMetadata: true },
    handler,
  );
  const reconcileMs = Number(deps.env['LOOPRAG_WEBHOOK_RECONCILE_MS'] ?? DEFAULT_RECONCILE_MS);
  const orphanAgeMs = Number(deps.env['LOOPRAG_WEBHOOK_ORPHAN_AGE_MS'] ?? DEFAULT_ORPHAN_AGE_MS);
  return startReconciler(
    { repo, queue: deps.queue, batchLimit: 100, orphanAgeMs, logger: deps.logger },
    reconcileMs,
  );
}
