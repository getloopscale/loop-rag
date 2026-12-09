/**
 * ROADMAP-v4 M1 (T1.2) — Gmail connector unit tests (hermetic: fake GmailClient).
 * No live Gmail, no GOOGLE_* env — the client port is injected.
 */
import { describe, expect, it, vi } from 'vitest';

import type { SourceRef } from 'looprag-core/connectors';

import { createGmailConnector, GmailHistoryExpiredError, type GmailClient } from './gmail-connector.js';

async function collect(stream: AsyncIterable<SourceRef>): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for await (const s of stream) out.push(s);
  return out;
}

function fakeClient(over: Partial<GmailClient>): GmailClient {
  return {
    listMessageIds: vi.fn(async () => []),
    getLatestHistoryId: vi.fn(async () => 'H0'),
    listHistory: vi.fn(async () => ({ addedIds: [], deletedIds: [], newHistoryId: 'H0' })),
    getMessage: vi.fn(async (id: string) => ({ subject: `S-${id}`, from: 'a@b.c', date: 'now', body: `body-${id}`, bodyIsHtml: false })),
    ...over,
  };
}

describe('gmail-connector (M1 T1.2)', () => {
  it('test_first_sync_lists_messages_and_captures_history_id', async () => {
    const client = fakeClient({
      listMessageIds: vi.fn(async () => ['m1', 'm2']),
      getLatestHistoryId: vi.fn(async () => 'H1'),
    });
    const conn = createGmailConnector(client);
    const res = await conn.discover();
    const sources = await collect(res.sources);
    expect(sources.map((s) => s.externalId)).toEqual(['m1', 'm2']);
    expect(res.nextCursor).toBe('H1');
  });

  it('test_incremental_sync_uses_history_with_prior_cursor', async () => {
    const client = fakeClient({
      listHistory: vi.fn(async () => ({ addedIds: ['m3'], deletedIds: ['mGone'], newHistoryId: 'H2' })),
    });
    const conn = createGmailConnector(client);
    const res = await conn.discover('H1');
    const sources = await collect(res.sources);
    expect(client.listHistory).toHaveBeenCalledWith('H1');
    expect(sources.find((s) => s.externalId === 'mGone')?.removed).toBe(true);
    expect(sources.find((s) => s.externalId === 'm3')?.removed).toBe(false);
    expect(res.nextCursor).toBe('H2');
  });

  it('test_fetch_returns_message_headers_and_body_text', async () => {
    const client = fakeClient({
      getMessage: vi.fn(async () => ({ subject: 'Quarterly report', from: 'ceo@co.com', date: 'd', body: 'Revenue is up.', bodyIsHtml: false })),
    });
    const conn = createGmailConnector(client);
    const content = await conn.fetch({ externalId: 'm1', name: 'm1', mimeType: 'text/plain' });
    expect(content.text).toContain('Quarterly report'); // subject header
    expect(content.text).toContain('Revenue is up.'); // body
  });

  it('test_incremental_sync_falls_back_to_full_on_expired_history', async () => {
    // Gmail 404 (expired historyId) → the connector must NOT loop; it falls back to a full sync.
    const client = fakeClient({
      listHistory: vi.fn(async () => {
        throw new GmailHistoryExpiredError('H1');
      }),
      listMessageIds: vi.fn(async () => ['m1', 'm2']),
      getLatestHistoryId: vi.fn(async () => 'H-NEW'),
    });
    const conn = createGmailConnector(client);
    const res = await conn.discover('H1');
    const sources = await collect(res.sources);
    expect(client.listMessageIds).toHaveBeenCalled(); // fell back to full enumerate
    expect(sources.map((s) => s.externalId)).toEqual(['m1', 'm2']);
    expect(res.nextCursor).toBe('H-NEW');
  });

  it('test_fetch_html_body_is_converted_to_text', async () => {
    const client = fakeClient({
      getMessage: vi.fn(async () => ({ subject: 'HTML mail', from: 'x', date: 'd', body: '<p>Hello <b>world</b></p>', bodyIsHtml: true })),
    });
    const conn = createGmailConnector(client);
    const content = await conn.fetch({ externalId: 'm1', name: 'm1', mimeType: 'text/plain' });
    expect(content.text).toContain('Hello'); // html converted to text via fileToText
    expect(content.text).toContain('world');
    expect(content.text).not.toContain('<p>'); // tags stripped
  });
});
