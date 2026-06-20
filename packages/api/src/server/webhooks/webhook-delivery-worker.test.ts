/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
/**
 * R4.1.6 T3.1 — webhook delivery worker handler unit tests.
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1
 *
 * The handler is the pg-boss work() callback. It:
 *  - Looks up endpoint via repo.getInternalById (with secret)
 *  - Signs payload via signer (T1.1)
 *  - Sends via sender (T1.3)
 *  - 2xx → markDelivered + complete
 *  - 4xx + 3xx → markFailed + throw NonRetriableError (job → DLQ immediately)
 *  - 5xx / network / timeout → markFailed + throw (pg-boss retries per policy)
 *  - EC-7: endpoint deleted (getInternalById null) → throw NonRetriableError
 */
import type PgBoss from 'pg-boss';
import { describe, expect, it, vi } from 'vitest';

import { createWebhookDeliveryHandler } from './webhook-delivery-worker.js';
import type { Clock, WebhookSender } from './webhook-sender.js';
import { UrlSafetyError } from '../webhooks/url-safety.js';
import type { VerifyResult } from './webhook-signing.js';
import type { WebhookEndpointInternal, WebhookEndpointsRepository } from '../store/webhook-endpoints-store.js';

const ENDPOINT_INTERNAL: WebhookEndpointInternal = {
  id: 'wh_a',
  workspace_id: 'default',
  name: 'e',
  url: 'https://r.test/w',
  collection_pattern: null,
  active: true,
  secret: 'sec1',
  created_at: '2026-06-08T00:00:00.000Z',
  updated_at: '2026-06-08T00:00:00.000Z',
};

const JOB_PAYLOAD = {
  event_id: 'evt_1',
  event_type: 'document.created' as const,
  data: { document_id: 'doc_1', collection: 'c1', occurred_at: '2026-06-08T00:00:00.000Z' },
};

const FIXED_CLOCK: Clock = { now: () => 1_700_000_000 };

/**
 * F#14 (code review 2026-06-13): the delivery worker now runs an injectable
 * SSRF guard before sending. These unit tests exercise delivery LOGIC, not
 * the guard (which has its own url-safety.test.ts), so they inject a
 * pass-through — exactly as they stub the sender/repo/signer.
 */
const allowAnyUrl = async (): Promise<void> => undefined;

function makeJob(opts: Partial<{ delivery_id: string; endpoint_id: string }> = {}): PgBoss.Job<{
  delivery_id: string;
  endpoint_id: string;
  payload: typeof JOB_PAYLOAD;
}> {
  return {
    id: 'job-1',
    name: 'webhook_delivery',
    data: {
      delivery_id: opts.delivery_id ?? 'whd_1',
      endpoint_id: opts.endpoint_id ?? 'wh_a',
      payload: JOB_PAYLOAD,
    },
    expireInSeconds: 60,
  };
}

function makeStubRepo(): Pick<
  WebhookEndpointsRepository,
  'getInternalById' | 'markDelivered' | 'markFailed'
> {
  return {
    getInternalById: vi.fn().mockResolvedValue(ENDPOINT_INTERNAL),
    markDelivered: vi.fn().mockResolvedValue(true),
    markFailed: vi.fn().mockResolvedValue(true),
  };
}

function makeStubSender(status: number): WebhookSender {
  return {
    send: vi.fn().mockResolvedValue({ status, headers: new Headers() }),
  };
}

function makeStubSenderRejecting(err: Error): WebhookSender {
  return { send: vi.fn().mockRejectedValue(err) };
}

const noVerify = (): VerifyResult => ({ valid: true });

describe('createWebhookDeliveryHandler (R4.1.6 T3.1)', () => {
  it('on 2xx → markDelivered + does NOT throw', async () => {
    const repo = makeStubRepo();
    const sender = makeStubSender(200);
    const handler = createWebhookDeliveryHandler({
      repo,
      sender,
      signer: { signWebhookBody: vi.fn().mockReturnValue('t=1700000000&s=' + 'a'.repeat(64)), verifyWebhookSignature: noVerify },
      clock: FIXED_CLOCK,
      assertUrlSafe: allowAnyUrl,
    });
    await expect(handler([makeJob()])).resolves.toBeUndefined();
    expect(repo.markDelivered).toHaveBeenCalledWith('whd_1', expect.any(Date));
    expect(repo.markFailed).not.toHaveBeenCalled();
  });

  it('signs body with secret + clock.now() — header reaches sender', async () => {
    const repo = makeStubRepo();
    const sender = makeStubSender(200);
    const signSpy = vi.fn().mockReturnValue('t=1700000000&s=' + 'b'.repeat(64));
    const handler = createWebhookDeliveryHandler({
      repo,
      sender,
      signer: { signWebhookBody: signSpy, verifyWebhookSignature: noVerify },
      clock: FIXED_CLOCK,
      assertUrlSafe: allowAnyUrl,
    });
    await handler([makeJob()]);
    expect(signSpy).toHaveBeenCalledWith('sec1', expect.any(Buffer), 1_700_000_000);
    const [sentReq] = (sender.send as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(sentReq.url).toBe('https://r.test/w');
    expect(sentReq.headers['x-loopscale-webhook-signature']).toBe('t=1700000000&s=' + 'b'.repeat(64));
    expect(sentReq.headers['content-type']).toBe('application/json');
  });

  it('on 4xx → markFailed + completes without throw (T1.5: non-retriable caught in outer handler)', async () => {
    const repo = makeStubRepo();
    const sender = makeStubSender(400);
    const handler = createWebhookDeliveryHandler({
      repo,
      sender,
      signer: { signWebhookBody: vi.fn().mockReturnValue('t=1&s=' + 'c'.repeat(64)), verifyWebhookSignature: noVerify },
      clock: FIXED_CLOCK,
      assertUrlSafe: allowAnyUrl,
    });
    // T1.5 fix: NonRetriableDeliveryError is caught in the outer loop so
    // pg-boss marks the job completed (no retry). Handler resolves normally.
    await expect(handler([makeJob()])).resolves.toBeUndefined();
    expect(repo.markFailed).toHaveBeenCalled();
    expect(repo.markDelivered).not.toHaveBeenCalled();
  });

  it('on 3xx → markFailed + completes without throw (T1.5: non-retriable)', async () => {
    const repo = makeStubRepo();
    const sender = makeStubSender(302);
    const handler = createWebhookDeliveryHandler({
      repo,
      sender,
      signer: { signWebhookBody: vi.fn().mockReturnValue('t=1&s=' + 'd'.repeat(64)), verifyWebhookSignature: noVerify },
      clock: FIXED_CLOCK,
      assertUrlSafe: allowAnyUrl,
    });
    await expect(handler([makeJob()])).resolves.toBeUndefined();
    expect(repo.markFailed).toHaveBeenCalled();
  });

  it('on 5xx → markFailed + throws (pg-boss retries per WEBHOOK_DELIVERY_SEND_OPTIONS)', async () => {
    const repo = makeStubRepo();
    const sender = makeStubSender(503);
    const handler = createWebhookDeliveryHandler({
      repo,
      sender,
      signer: { signWebhookBody: vi.fn().mockReturnValue('t=1&s=' + 'e'.repeat(64)), verifyWebhookSignature: noVerify },
      clock: FIXED_CLOCK,
      assertUrlSafe: allowAnyUrl,
    });
    await expect(handler([makeJob()])).rejects.toThrow();
    expect(repo.markFailed).toHaveBeenCalled();
  });

  it('on network error → markFailed + throws (retriable; pg-boss applies policy)', async () => {
    const repo = makeStubRepo();
    const sender = makeStubSenderRejecting(new Error('ECONNRESET'));
    const handler = createWebhookDeliveryHandler({
      repo,
      sender,
      signer: { signWebhookBody: vi.fn().mockReturnValue('t=1&s=' + 'f'.repeat(64)), verifyWebhookSignature: noVerify },
      clock: FIXED_CLOCK,
      assertUrlSafe: allowAnyUrl,
    });
    await expect(handler([makeJob()])).rejects.toThrow(/ECONNRESET/);
    expect(repo.markFailed).toHaveBeenCalled();
  });

  it('EC-7: endpoint cascade-deleted between enqueue and dispatch → completes (T1.5: non-retriable caught)', async () => {
    const repo = {
      getInternalById: vi.fn().mockResolvedValue(null),
      markDelivered: vi.fn(),
      markFailed: vi.fn(),
    };
    const sender = makeStubSender(200);
    const handler = createWebhookDeliveryHandler({
      repo,
      sender,
      signer: { signWebhookBody: vi.fn(), verifyWebhookSignature: noVerify },
      clock: FIXED_CLOCK,
      assertUrlSafe: allowAnyUrl,
    });
    // T1.5 fix: NonRetriableDeliveryError caught in outer loop → resolves normally
    await expect(handler([makeJob()])).resolves.toBeUndefined();
    expect(sender.send).not.toHaveBeenCalled();
    expect(repo.markFailed).not.toHaveBeenCalled();
  });

  it('iterates multiple jobs in a single call (pg-boss batching)', async () => {
    const repo = makeStubRepo();
    const sender = makeStubSender(200);
    const handler = createWebhookDeliveryHandler({
      repo,
      sender,
      signer: { signWebhookBody: vi.fn().mockReturnValue('t=1&s=' + 'g'.repeat(64)), verifyWebhookSignature: noVerify },
      clock: FIXED_CLOCK,
      assertUrlSafe: allowAnyUrl,
    });
    await handler([
      makeJob({ delivery_id: 'whd_1' }),
      makeJob({ delivery_id: 'whd_2' }),
    ]);
    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(repo.markDelivered).toHaveBeenCalledTimes(2);
  });

  // F#14 (code review 2026-06-13): endpoint URL must pass the SSRF guard
  // before the worker fetches it (the guard that protects POST /documents/url
  // was not reused for webhook delivery). An unsafe URL → markFailed +
  // NON-retriable (a private URL won't become public on retry), and the
  // sender is never invoked.
  it('F#14 — unsafe endpoint url → markFailed + non-retriable; sender NOT called', async () => {
    const repo = makeStubRepo();
    const sender = makeStubSender(200);
    const handler = createWebhookDeliveryHandler({
      repo,
      sender,
      signer: { signWebhookBody: vi.fn(), verifyWebhookSignature: noVerify },
      clock: FIXED_CLOCK,
      assertUrlSafe: async () => {
        throw new UrlSafetyError('private_ip', '127.0.0.1');
      },
    });
    await expect(handler([makeJob()])).resolves.toBeUndefined();
    expect(sender.send).not.toHaveBeenCalled();
    expect(repo.markFailed).toHaveBeenCalled();
    expect(repo.markDelivered).not.toHaveBeenCalled();
  });

  // F#16 (code review 2026-06-13): attempt_count was hard-coded to 1 on every
  // retry, erasing retry history from the audit log. With includeMetadata the
  // pg-boss job carries retryCount; attempt_count = retryCount + 1.
  it('F#16 — attempt_count reflects job.retryCount + 1 (audit retry history)', async () => {
    const repo = makeStubRepo();
    const sender = makeStubSender(503); // retriable failure
    const handler = createWebhookDeliveryHandler({
      repo,
      sender,
      signer: { signWebhookBody: vi.fn().mockReturnValue('t=1&s=' + 'h'.repeat(64)), verifyWebhookSignature: noVerify },
      clock: FIXED_CLOCK,
      assertUrlSafe: allowAnyUrl,
    });
    const job = { ...makeJob(), retryCount: 2 } as PgBoss.Job<{
      delivery_id: string;
      endpoint_id: string;
      payload: typeof JOB_PAYLOAD;
    }>;
    await expect(handler([job])).rejects.toThrow();
    expect(repo.markFailed).toHaveBeenCalledWith('whd_1', expect.objectContaining({ attempt_count: 3 }));
  });
});
