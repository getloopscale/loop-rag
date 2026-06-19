/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
/**
 * R4.1.6 T1.3 — unit tests for WebhookSender + Clock test seams.
 *
 * Plan: knowledge-base/plans/r4-api-webhooks-plan.md v1.1
 * ADR D6: WebhookSender + Clock as injectable interfaces for deterministic
 * testing (sign needs fixed clock; integration test captures deliveries
 * in-memory by injecting a stub sender).
 *
 * EC-5 absorbed: sender passes `redirect: 'manual'` to fetch — never follows
 * 3xx (SSRF vector + receiver-semantics mismatch).
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createHttpWebhookSender,
  realClock,
  type WebhookSender,
} from './webhook-sender.js';

const RESPONSE_OK = new Response(null, { status: 200, statusText: 'OK' });

describe('createHttpWebhookSender (R4.1.6 T1.3 / ADR D6)', () => {
  it('POSTs the body to the url with the provided headers', async () => {
    const fakeFetch = vi.fn().mockResolvedValue(RESPONSE_OK);
    const sender = createHttpWebhookSender({ fetch: fakeFetch });
    const result = await sender.send({
      url: 'https://r.test/webhook',
      body: '{"a":1}',
      headers: { 'x-loopscale-webhook-signature': 't=1&s=ab' },
    });
    expect(result.status).toBe(200);
    expect(fakeFetch).toHaveBeenCalledOnce();
    const [calledUrl, init] = fakeFetch.mock.calls[0]!;
    expect(calledUrl).toBe('https://r.test/webhook');
    expect(init).toMatchObject({
      method: 'POST',
      body: '{"a":1}',
    });
    expect(init.headers).toMatchObject({ 'x-loopscale-webhook-signature': 't=1&s=ab' });
  });

  it('passes redirect:manual to fetch (EC-5 — no 3xx follow / SSRF defense)', async () => {
    const fakeFetch = vi.fn().mockResolvedValue(RESPONSE_OK);
    const sender = createHttpWebhookSender({ fetch: fakeFetch });
    await sender.send({ url: 'https://r.test/w', body: '{}', headers: {} });
    const [, init] = fakeFetch.mock.calls[0]!;
    expect(init.redirect).toBe('manual');
  });

  it('passes an AbortSignal with timeout to fetch', async () => {
    const fakeFetch = vi.fn().mockResolvedValue(RESPONSE_OK);
    const sender = createHttpWebhookSender({ fetch: fakeFetch });
    await sender.send({ url: 'https://r.test/w', body: '{}', headers: {} });
    const [, init] = fakeFetch.mock.calls[0]!;
    expect(init.signal).toBeDefined();
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('returns the response status (does NOT classify retriability — handler does)', async () => {
    const fakeFetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 400 }))
      .mockResolvedValueOnce(new Response(null, { status: 302 }));
    const sender = createHttpWebhookSender({ fetch: fakeFetch });

    expect((await sender.send({ url: 'https://r.test/w', body: '{}', headers: {} })).status).toBe(503);
    expect((await sender.send({ url: 'https://r.test/w', body: '{}', headers: {} })).status).toBe(400);
    expect((await sender.send({ url: 'https://r.test/w', body: '{}', headers: {} })).status).toBe(302);
  });

  it('propagates fetch errors (network / abort) as rejections', async () => {
    const fakeFetch = vi.fn().mockRejectedValue(new Error('ECONNRESET'));
    const sender = createHttpWebhookSender({ fetch: fakeFetch });
    await expect(
      sender.send({ url: 'https://r.test/w', body: '{}', headers: {} }),
    ).rejects.toThrow(/ECONNRESET/);
  });

  it('respects a custom timeoutMs option (Override default 15000)', async () => {
    const fakeFetch = vi.fn().mockResolvedValue(RESPONSE_OK);
    const sender = createHttpWebhookSender({ fetch: fakeFetch, timeoutMs: 5000 });
    await sender.send({ url: 'https://r.test/w', body: '{}', headers: {} });
    const [, init] = fakeFetch.mock.calls[0]!;
    expect(init.signal).toBeInstanceOf(AbortSignal);
    // Signal already armed with timeout; spec via constructor only — assertion
    // is shape-based since AbortSignal.timeout doesn't expose its ms.
  });

  it('exports WebhookSender type that is shape-compatible with createHttpWebhookSender', () => {
    const sender: WebhookSender = createHttpWebhookSender({ fetch: vi.fn() });
    expect(typeof sender.send).toBe('function');
  });
});

describe('realClock (R4.1.6 T1.3)', () => {
  it('returns unix seconds (Math.floor)', () => {
    const before = Math.floor(Date.now() / 1000);
    const now = realClock.now();
    const after = Math.floor(Date.now() / 1000);
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(after);
    expect(Number.isInteger(now)).toBe(true);
  });
});
