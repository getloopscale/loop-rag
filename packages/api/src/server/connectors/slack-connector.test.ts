/**
 * M17 — SlackConnector unit tests (hermetic, fake SlackClient).
 * Proves: per-channel watermark discover, thread + standalone SourceRefs by
 * external_id={channel}:{ts}, reply not double-emitted, non-member/not_in_channel
 * skip, token-revoked fail-closed, bounded 429 retry, fetch thread-assembly +
 * mention strip, standalone cached-text fetch. No Slack network.
 */
import { describe, expect, it, vi } from 'vitest';

import type { SourceRef } from 'looprag-core/connectors';

import { SlackApiError, type SlackChannel, type SlackClient, type SlackMessage } from './slack-client.js';
import { createSlackConnector, renderSlackText } from './slack-connector.js';

function fakeClient(over: Partial<SlackClient> = {}): SlackClient {
  return {
    listChannels: vi.fn(async () => ({ channels: [] as SlackChannel[], nextCursor: '' })),
    getHistory: vi.fn(async () => ({ messages: [] as SlackMessage[], nextCursor: '' })),
    getReplies: vi.fn(async () => ({ messages: [] as SlackMessage[], nextCursor: '' })),
    workspaceUrl: vi.fn(async () => undefined),
    userName: vi.fn(async () => undefined),
    ...over,
  };
}

async function collect(sources: AsyncIterable<SourceRef>): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for await (const s of sources) out.push(s);
  return out;
}

const noSleep = { sleep: async (): Promise<void> => undefined };
const oneChannel: SlackClient['listChannels'] = vi.fn(async () => ({
  channels: [{ id: 'C1', name: 'general', isMember: true }], nextCursor: '',
}));

describe('renderSlackText', () => {
  it('strips mention/link syntax, keeps labels, unescapes entities last', () => {
    expect(renderSlackText('hi <@U123> and <#C1|general>')).toBe('hi @U123 and general');
    expect(renderSlackText('see <https://x.com|the docs>')).toBe('see the docs');
    expect(renderSlackText('bare <https://x.com>')).toBe('bare https://x.com');
    expect(renderSlackText('<!here> ping <!channel>')).toBe('@here ping @channel');
    expect(renderSlackText('a &amp; b &lt;c&gt;')).toBe('a & b <c>');
  });

  // Regression (SLACK-SEC-01 / CWE-116): `&amp;` MUST be unescaped LAST OF ALL, else a
  // user-typed literal `&lt;` (on the wire as `&amp;lt;`) is double-decoded into `<`,
  // reconstructing live tags (latent stored-injection into RAG-ingested text).
  it('unescapes &amp; LAST — a literal escaped entity is not double-decoded into a tag', () => {
    expect(renderSlackText('&amp;lt;')).toBe('&lt;'); // NOT '<'
    expect(renderSlackText('&amp;gt;')).toBe('&gt;'); // NOT '>'
    expect(renderSlackText('&amp;lt;img src=x onerror=alert(1)&amp;gt;')).toBe('&lt;img src=x onerror=alert(1)&gt;');
    expect(renderSlackText('&lt;@U1&gt;')).toBe('<@U1>'); // an escaped (non-)mention stays literal after decode
  });
});

describe('SlackConnector', () => {
  it('test_first_discover_lists_channels_and_emits_thread_and_standalone_refs', async () => {
    const getHistory = vi.fn(async () => ({
      messages: [
        { ts: '300.0', threadTs: '300.0', text: 'root', replyCount: 2 }, // thread root
        { ts: '200.0', text: 'standalone' }, // standalone (no threadTs)
        { ts: '150.0', threadTs: '300.0', text: 'a reply' }, // reply → NOT emitted
      ] as SlackMessage[],
      nextCursor: '',
    }));
    const conn = createSlackConnector(fakeClient({ listChannels: oneChannel, getHistory }), noSleep);
    const { sources, nextCursor } = await conn.discover();
    const refs = await collect(sources);
    expect(refs.map((r) => r.externalId).sort()).toEqual(['C1:200.0', 'C1:300.0']); // thread + standalone; reply excluded
    expect(JSON.parse(nextCursor)).toEqual({ C1: '300.0' }); // newest ts watermark per channel
  });

  it('test_incremental_passes_oldest_per_channel', async () => {
    const getHistory = vi.fn(async () => ({ messages: [], nextCursor: '' }));
    const conn = createSlackConnector(fakeClient({ listChannels: oneChannel, getHistory }), noSleep);
    await conn.discover(JSON.stringify({ C1: '100.0' }));
    expect(getHistory).toHaveBeenCalledWith('C1', { oldest: '100.0' });
  });

  it('test_non_member_channel_skipped', async () => {
    const listChannels = vi.fn(async () => ({
      channels: [{ id: 'C1', name: 'general', isMember: true }, { id: 'C2', name: 'random', isMember: false }],
      nextCursor: '',
    }));
    const getHistory = vi.fn(async () => ({ messages: [{ ts: '1.0', text: 'x' }] as SlackMessage[], nextCursor: '' }));
    const conn = createSlackConnector(fakeClient({ listChannels, getHistory }), noSleep);
    await collect((await conn.discover()).sources);
    expect(getHistory).toHaveBeenCalledTimes(1); // only the member channel C1 is walked
    expect(getHistory).toHaveBeenCalledWith('C1', {});
  });

  it('test_not_in_channel_skipped_sweep_continues', async () => {
    const listChannels = vi.fn(async () => ({
      channels: [{ id: 'C1', name: 'a', isMember: true }, { id: 'C2', name: 'b', isMember: true }],
      nextCursor: '',
    }));
    const getHistory = vi.fn(async (ch: string) => {
      if (ch === 'C1') throw new SlackApiError({ slackError: 'not_in_channel', status: 200, fatal: false, skippable: true, retryable: false, retryAfter: 0 });
      return { messages: [{ ts: '5.0', text: 'ok' }] as SlackMessage[], nextCursor: '' };
    });
    const skips: string[] = [];
    const conn = createSlackConnector(fakeClient({ listChannels, getHistory }), { ...noSleep, onSkip: (e) => skips.push(e.channel) });
    // seed C1 with a prior watermark to prove a SKIP leaves it UNADVANCED (no data loss).
    const { sources, nextCursor } = await conn.discover(JSON.stringify({ C1: '3.0' }));
    const refs = await collect(sources);
    expect(refs.map((r) => r.externalId)).toEqual(['C2:5.0']); // C1 skipped, C2 emitted
    expect(skips).toContain('C1');
    // TQ-01 data-loss invariant: the skipped channel keeps its PRIOR watermark (retried next
    // run); only the drained channel advanced. A regression advancing C1 past un-ingested
    // messages would be SILENT data loss — this assertion locks it.
    expect(JSON.parse(nextCursor)).toEqual({ C1: '3.0', C2: '5.0' });
  });

  it('advances BOTH member channels independently in the watermark map (per-channel cursor)', async () => {
    const listChannels = vi.fn(async () => ({
      channels: [{ id: 'C1', name: 'a', isMember: true }, { id: 'C2', name: 'b', isMember: true }],
      nextCursor: '',
    }));
    const getHistory = vi.fn(async (ch: string) => ({
      messages: [{ ts: ch === 'C1' ? '10.0' : '20.0', text: 'x' }] as SlackMessage[], nextCursor: '',
    }));
    const conn = createSlackConnector(fakeClient({ listChannels, getHistory }), noSleep);
    const { nextCursor } = await conn.discover();
    expect(JSON.parse(nextCursor)).toEqual({ C1: '10.0', C2: '20.0' }); // both keys advance to their own newest ts
  });

  it('test_token_revoked_fails_closed', async () => {
    const getHistory = vi.fn(async () => {
      throw new SlackApiError({ slackError: 'token_revoked', status: 200, fatal: true, skippable: false, retryable: false, retryAfter: 0 });
    });
    const conn = createSlackConnector(fakeClient({ listChannels: oneChannel, getHistory }), noSleep);
    // discover() eagerly walks channels → a fatal error rejects the discover call itself.
    await expect(conn.discover()).rejects.toBeInstanceOf(SlackApiError);
  });

  it('test_bounded_retry_then_typed_error', async () => {
    let calls = 0;
    const throttled = (): SlackApiError => new SlackApiError({ slackError: 'ratelimited', status: 429, fatal: false, skippable: false, retryable: true, retryAfter: 1 });
    const getHistory = vi.fn(async () => {
      calls += 1;
      if (calls <= 2) throw throttled();
      return { messages: [{ ts: '9.0', text: 'ok' }] as SlackMessage[], nextCursor: '' };
    });
    const conn = createSlackConnector(fakeClient({ listChannels: oneChannel, getHistory }), noSleep);
    const refs = await collect((await conn.discover()).sources);
    expect(refs.map((r) => r.externalId)).toEqual(['C1:9.0']);
    expect(calls).toBe(3);

    // persistent 429 → propagates the typed error (discover is eager).
    const always = vi.fn(async () => { throw throttled(); });
    const conn2 = createSlackConnector(fakeClient({ listChannels: oneChannel, getHistory: always }), noSleep);
    await expect(conn2.discover()).rejects.toBeInstanceOf(SlackApiError);
  });

  it('honors the Retry-After DURATION on a throttle (sleeps retryAfter*1000ms)', async () => {
    // ADR-1 "Retry-After correctness" — assert the connector actually waits the advised time.
    const sleepSpy = vi.fn(async () => undefined);
    let calls = 0;
    const getHistory = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new SlackApiError({ slackError: 'ratelimited', status: 429, fatal: false, skippable: false, retryable: true, retryAfter: 7 });
      return { messages: [{ ts: '1.0', text: 'ok' }] as SlackMessage[], nextCursor: '' };
    });
    const conn = createSlackConnector(fakeClient({ listChannels: oneChannel, getHistory }), { sleep: sleepSpy });
    await collect((await conn.discover()).sources);
    expect(sleepSpy).toHaveBeenCalledWith(7000); // retryAfter (7s) → 7000ms, not a fixed backoff
  });

  it('fetch throws a typed error on a malformed externalId (no silent corruption)', async () => {
    const conn = createSlackConnector(fakeClient(), noSleep);
    await expect(conn.fetch({ externalId: 'no-colon', name: 'x', mimeType: 'text/plain' })).rejects.toThrow(/malformed externalId/);
  });

  it('test_fetch_thread_assembles_and_strips_mentions', async () => {
    const getHistory = vi.fn(async () => ({
      messages: [{ ts: 'T1', threadTs: 'T1', text: 'root <@U1>', replyCount: 1 }] as SlackMessage[], nextCursor: '',
    }));
    const getReplies = vi.fn(async () => ({
      messages: [
        { ts: 'T1', threadTs: 'T1', text: 'root <@U1>' },
        { ts: 'R1', threadTs: 'T1', text: 'reply <#C1|general>' },
      ] as SlackMessage[], nextCursor: '',
    }));
    const conn = createSlackConnector(fakeClient({ listChannels: oneChannel, getHistory, getReplies }), noSleep);
    const [ref] = await collect((await conn.discover()).sources);
    const content = await conn.fetch(ref!);
    expect(getReplies).toHaveBeenCalledWith('C1', 'T1', undefined);
    expect(content.text).toBe('root @U1\n\nreply general');
    expect(content.mimeType).toBe('text/plain');
  });

  it('test_fetch_standalone_returns_cached_text (no getReplies call)', async () => {
    const getHistory = vi.fn(async () => ({ messages: [{ ts: '2.0', text: 'solo <@U9>' }] as SlackMessage[], nextCursor: '' }));
    const getReplies = vi.fn(async () => ({ messages: [] as SlackMessage[], nextCursor: '' }));
    const conn = createSlackConnector(fakeClient({ listChannels: oneChannel, getHistory, getReplies }), noSleep);
    const [ref] = await collect((await conn.discover()).sources);
    const content = await conn.fetch(ref!);
    expect(content.text).toBe('solo @U9');
    expect(getReplies).not.toHaveBeenCalled(); // standalone uses the cached text
  });

  it('paginates a channel history across cursor pages', async () => {
    const getHistory = vi.fn(async (_ch: string, opts: { cursor?: string }) =>
      opts.cursor === 'P2'
        ? { messages: [{ ts: '1.0', text: 'old' }] as SlackMessage[], nextCursor: '' }
        : { messages: [{ ts: '2.0', text: 'new' }] as SlackMessage[], nextCursor: 'P2' },
    );
    const conn = createSlackConnector(fakeClient({ listChannels: oneChannel, getHistory }), noSleep);
    const refs = await collect((await conn.discover()).sources);
    expect(refs.map((r) => r.externalId).sort()).toEqual(['C1:1.0', 'C1:2.0']);
  });
});

// #321 — an unclosed run of '<' made the mention/link grammar backtrack quadratically:
// 50k took 3.3 s on message text that comes from the tenant's Slack workspace.
describe('renderSlackText on hostile text', () => {
  it('returns quickly on a long run of unclosed angle brackets', () => {
    const started = performance.now();
    expect(renderSlackText('<'.repeat(50_000))).toBe('<'.repeat(50_000));
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('renders the token closest to its closing bracket', () => {
    expect(renderSlackText('a < b <@U1> <https://x.test|docs>')).toBe('a < b @U1 docs');
  });
});
