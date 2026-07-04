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

  it('test_ok_false_token_revoked_is_fatal', async () => {
    const fetchImpl = fakeFetch(() => ({ body: { ok: false, error: 'token_revoked' } }));
    const client = createSlackClient(TOKEN, fetchImpl);
    await client.listChannels().catch((e: SlackApiError) => {
      expect(e).toBeInstanceOf(SlackApiError);
      expect(e.slackError).toBe('token_revoked');
      expect(e.fatal).toBe(true);
      expect(e.retryable).toBe(false);
    });
    await expect(client.listChannels()).rejects.toBeInstanceOf(SlackApiError);
  });

  it('test_ok_false_not_in_channel_is_skippable', async () => {
    const fetchImpl = fakeFetch(() => ({ body: { ok: false, error: 'not_in_channel' } }));
    const client = createSlackClient(TOKEN, fetchImpl);
    await client.getHistory('C1', {}).catch((e: SlackApiError) => {
      expect(e.slackError).toBe('not_in_channel');
      expect(e.skippable).toBe(true);
      expect(e.fatal).toBe(false);
    });
    await expect(client.getHistory('C1', {})).rejects.toBeInstanceOf(SlackApiError);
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
});
