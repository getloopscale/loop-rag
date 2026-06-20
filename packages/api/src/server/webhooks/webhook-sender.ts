/**
 * R4.1.6 T1.3 — WebhookSender + Clock test-seam interfaces + HTTP impl.
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1 (ADR D6)
 *
 * - `WebhookSender` interface: one method `send({url, body, headers}) → {status, headers}`.
 *   Concrete `createHttpWebhookSender({fetch, timeoutMs?})` uses Node 20 native
 *   `fetch` + `AbortSignal.timeout(15_000)` per ADR D4 (zero new deps).
 * - `Clock` interface + `realClock`: one method `now()` returning unix seconds.
 *   Test seam for signing (signature determinism requires fixed clock).
 *
 * EC-5 absorbed: `redirect: 'manual'` — sender does NOT follow 3xx (SSRF
 * defense; also receiver semantics — a 3xx response from the receiver is
 * meaningful, not a routing instruction).
 *
 * Per ADR D4: ZERO new runtime deps. Node 20 `globalThis.fetch` only.
 */

export interface WebhookSendRequest {
  readonly url: string;
  readonly body: string;
  readonly headers: Record<string, string>;
}

export interface WebhookSendResponse {
  readonly status: number;
  readonly headers: Headers;
}

export interface WebhookSender {
  send(req: WebhookSendRequest): Promise<WebhookSendResponse>;
}

export interface Clock {
  now(): number;
}

export const realClock: Clock = {
  now: () => Math.floor(Date.now() / 1000),
};

interface CreateHttpWebhookSenderOptions {
  readonly fetch: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

export function createHttpWebhookSender(opts: CreateHttpWebhookSenderOptions): WebhookSender {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    async send(req: WebhookSendRequest): Promise<WebhookSendResponse> {
      const response = await opts.fetch(req.url, {
        method: 'POST',
        body: req.body,
        headers: req.headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { status: response.status, headers: response.headers };
    },
  };
}
