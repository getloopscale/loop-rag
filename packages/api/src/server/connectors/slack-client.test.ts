/**
 * M17 — SlackClient adapter unit tests (hermetic, injected fetch).
 * Proves: conversations.list pagination + is_member flag, conversations.history
 * oldest + pagination, conversations.replies parent+replies, and the Slack error
 * taxonomy (ok:false on HTTP 200 → typed SlackApiError classified fatal/skip/retryable;
 * 429 status OR error:ratelimited → retryable with Retry-After). No Slack network.
 */
import { describe, expect, it, vi } from 'vitest';

import { createSlackClient, SlackApiError, type SlackFetch } from './slack-client.js';

/** Build a fake Slack `fetch` that maps URL → a queued JSON body (+ status/headers). */
function fakeFetch(
  handler: (url: string) => { status?: number; headers?: Record<string, string>; body: unknown },
): SlackFetch {
  return vi.fn(async (url: string) => {
    const r = handler(url);
    const headers = new Map(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    return {
      status: r.status ?? 200,
      headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null },
      json: async () => r.body,
    };
  });
}

const TOKEN = 'xoxb-test-token';

describe('SlackClient', () => {
  it('test_list_channels_paginates_and_flags_membership', async () => {
    const fetchImpl = fakeFetch((url) =>
      url.includes('cursor=PAGE2')
        ? { body: { ok: true, channels: [{ id: 'C2', name: 'random', is_member: false }], response_metadata: { next_cursor: '' } } }
        : { body: { ok: true, channels: [{ id: 'C1', name: 'general', is_member: true }], response_metadata: { next_cursor: 'PAGE2' } } },
    );
    const client = createSlackClient(TOKEN, fetchImpl);
    const first = await client.listChannels();
    expect(first.channels).toEqual([{ id: 'C1', name: 'general', isMember: true }]);
    expect(first.nextCursor).toBe('PAGE2');
    const second = await client.listChannels('PAGE2');
    expect(second.channels).toEqual([{ id: 'C2', name: 'random', isMember: false }]);
    expect(second.nextCursor).toBe('');
  });

  it('sends the bot token as a Bearer header (never in the query string)', async () => {
    const fetchImpl = fakeFetch(() => ({ body: { ok: true, channels: [], response_metadata: { next_cursor: '' } } }));
    const client = createSlackClient(TOKEN, fetchImpl);
    await client.listChannels();
    const call = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(call[1].headers['Authorization']).toBe(`Bearer ${TOKEN}`);
    expect(call[0]).not.toContain(TOKEN); // never a query-string token
  });

  it('test_get_history_passes_oldest_and_paginates', async () => {
    const fetchImpl = fakeFetch((url) =>
      url.includes('cursor=H2')
        ? { body: { ok: true, messages: [{ ts: '90.0', text: 'older' }], has_more: false, response_metadata: { next_cursor: '' } } }
        : { body: { ok: true, messages: [{ ts: '100.0', text: 'newer' }], has_more: true, response_metadata: { next_cursor: 'H2' } } },
    );
    const client = createSlackClient(TOKEN, fetchImpl);
    const first = await client.getHistory('C1', { oldest: '50.0' });
    expect((fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toContain('oldest=50.0');
    expect(first.messages.map((m) => m.ts)).toEqual(['100.0']);
    expect(first.nextCursor).toBe('H2');
  });

  it('test_get_replies_returns_parent_plus_replies', async () => {
    const fetchImpl = fakeFetch(() => ({
      body: { ok: true, messages: [
        { ts: 'T1', thread_ts: 'T1', text: 'parent', reply_count: 1 },
        { ts: 'R1', thread_ts: 'T1', text: 'reply' },
      ], has_more: false, response_metadata: { next_cursor: '' } },
    }));
    const client = createSlackClient(TOKEN, fetchImpl);
    const res = await client.getReplies('C1', 'T1');
    expect(res.messages.map((m) => m.text)).toEqual(['parent', 'reply']);
    expect((fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toContain('ts=T1');
  });

  // TQ-03 — the FULL fatal/skippable taxonomy (every code, not a sample) so removing a code
  // from either Set (fail-OPEN regression) fails a test.
  it.each([
    'invalid_auth', 'token_revoked', 'account_inactive', 'not_authed', 'token_expired', 'missing_scope',
  ])('classifies %s as FATAL (non-retryable, non-skippable)', async (code) => {
    const client = createSlackClient(TOKEN, fakeFetch(() => ({ body: { ok: false, error: code } })));
    await expect(client.listChannels()).rejects.toMatchObject({ slackError: code, fatal: true, skippable: false, retryable: false });
  });

  it.each(['not_in_channel', 'channel_not_found', 'is_archived'])(
    'classifies %s as SKIPPABLE (non-fatal, non-retryable)',
    async (code) => {
      const client = createSlackClient(TOKEN, fakeFetch(() => ({ body: { ok: false, error: code } })));
      await expect(client.getHistory('C1', {})).rejects.toMatchObject({ slackError: code, skippable: true, fatal: false, retryable: false });
    },
  );

  it('classifies an unknown error code as non-fatal non-skippable (surfaced, not swallowed)', async () => {
    const client = createSlackClient(TOKEN, fakeFetch(() => ({ body: { ok: false, error: 'weird_new_code' } })));
    await expect(client.listChannels()).rejects.toMatchObject({ slackError: 'weird_new_code', fatal: false, skippable: false });
  });

  it('test_429_http_status_is_retryable_with_retry_after', async () => {
    const fetchImpl = fakeFetch(() => ({ status: 429, headers: { 'retry-after': '3' }, body: {} }));
    const client = createSlackClient(TOKEN, fetchImpl);
    await expect(client.listChannels()).rejects.toMatchObject({ name: 'SlackApiError', retryable: true, retryAfter: 3 });
  });

  it('test_ratelimited_body_on_200_is_retryable', async () => {
    const fetchImpl = fakeFetch(() => ({ status: 200, headers: { 'retry-after': '5' }, body: { ok: false, error: 'ratelimited' } }));
    const client = createSlackClient(TOKEN, fetchImpl);
    await expect(client.listChannels()).rejects.toMatchObject({ name: 'SlackApiError', retryable: true, retryAfter: 5 });
  });

  it('a missing Retry-After defaults to 1 second', async () => {
    const fetchImpl = fakeFetch(() => ({ status: 429, body: {} }));
    const client = createSlackClient(TOKEN, fetchImpl);
    await expect(client.listChannels()).rejects.toMatchObject({ retryAfter: 1 });
  });

  // SLACK-SEC-02 — an absurd Retry-After cannot wedge the worker for days; it is capped.
  it('caps an oversized Retry-After at 60 seconds', async () => {
    const fetchImpl = fakeFetch(() => ({ status: 429, headers: { 'retry-after': '999999' }, body: {} }));
    const client = createSlackClient(TOKEN, fetchImpl);
    await expect(client.listChannels()).rejects.toMatchObject({ retryAfter: 60 });
  });

  // ARCH-M17-02 — a 5xx (Slack outage) is a transient throttle → retryable (parity with M14),
  // and the body is NOT parsed (may be non-JSON HTML), so this never throws a raw SyntaxError.
  it('treats a 5xx as a retryable throttle without parsing a (possibly non-JSON) body', async () => {
    const fetchImpl = fakeFetch(() => ({
      status: 503, headers: { 'retry-after': '2' },
      body: { throw: () => { throw new Error('json() must not be called on 5xx'); } }, // sentinel — json() unused
    }));
    const client = createSlackClient(TOKEN, fetchImpl);
    await expect(client.listChannels()).rejects.toMatchObject({ name: 'SlackApiError', slackError: 'server_error', retryable: true, retryAfter: 2 });
  });

  // SLACK-INFO-01 — a non-JSON body on a non-throttle status surfaces as a TYPED error, never a raw SyntaxError.
  it('maps a non-JSON body (json() throws) to a typed non-retryable error', async () => {
    const fetchImpl: SlackFetch = vi.fn(async () => ({
      status: 200,
      headers: { get: () => null },
      json: async () => { throw new SyntaxError('Unexpected token < in JSON'); },
    }));
    const client = createSlackClient(TOKEN, fetchImpl);
    await expect(client.listChannels()).rejects.toMatchObject({ name: 'SlackApiError', slackError: 'invalid_response', retryable: false });
  });
});
