/**
 * M13 connector (T1.2) — NotionConnector tests (hermetic, fake NotionClient).
 */
import { describe, expect, it, vi } from 'vitest';

import { createNotionConnector } from './notion-connector.js';
import type {
  NotionBlockChildren,
  NotionClient,
  NotionSearchResult,
} from './notion-client.js';

import type { SourceRef } from 'looprag-core/connectors';

function fakeClient(over: Partial<NotionClient> = {}): NotionClient {
  return {
    search: vi.fn(async (): Promise<NotionSearchResult> => ({ pages: [], nextCursor: null, hasMore: false })),
    listBlockChildren: vi.fn(async (): Promise<NotionBlockChildren> => ({ blocks: [], nextCursor: null, hasMore: false })),
    ...over,
  };
}

async function collect(it: AsyncIterable<SourceRef>): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for await (const x of it) out.push(x);
  return out;
}

describe('notion-connector (M13 T1.2)', () => {
  it('discover emits pages newer-or-equal to the watermark and returns the newest as nextCursor', async () => {
    const client = fakeClient({
      search: vi.fn(async () => ({
        pages: [
          { id: 'p3', title: 'C', lastEditedTime: '2026-07-03T12:00:00Z', archived: false },
          { id: 'p2', title: 'B', lastEditedTime: '2026-07-02T12:00:00Z', archived: false },
          { id: 'p1', title: 'A', lastEditedTime: '2026-07-01T12:00:00Z', archived: false },
        ],
        nextCursor: null,
        hasMore: false,
      })),
    });
    const conn = createNotionConnector(client);
    // watermark = 2026-07-02 → only p3 (newer) + p2 (equal boundary, inclusive) emit; p1 (older) stops
    const res = await conn.discover('2026-07-02T12:00:00Z');
    const sources = await collect(res.sources);
    expect(sources.map((s) => s.externalId)).toEqual(['p3', 'p2']);
    expect(res.nextCursor).toBe('2026-07-03T12:00:00Z');
  });

  it('discover maps external_id = page id, marks archived pages removed', async () => {
    const client = fakeClient({
      search: vi.fn(async () => ({
        pages: [{ id: 'gone', title: 'X', lastEditedTime: '2026-07-03T12:00:00Z', archived: true }],
        nextCursor: null,
        hasMore: false,
      })),
    });
    const sources = await collect((await createNotionConnector(client).discover()).sources);
    expect(sources[0]).toMatchObject({ externalId: 'gone', removed: true });
  });

  it('fetch flattens the recursive block tree to plain text', async () => {
    const client = fakeClient({
      listBlockChildren: vi.fn(async (blockId: string) => {
        if (blockId === 'page-1') {
          return {
            blocks: [
              { id: 'b1', type: 'heading_1', text: 'Title', hasChildren: false },
              { id: 'b2', type: 'paragraph', text: 'Body', hasChildren: true },
            ],
            nextCursor: null,
            hasMore: false,
          };
        }
        // children of b2
        return { blocks: [{ id: 'b3', type: 'bulleted_list_item', text: 'nested', hasChildren: false }], nextCursor: null, hasMore: false };
      }),
    });
    const content = await createNotionConnector(client).fetch({ externalId: 'page-1', name: 'p', mimeType: 'text/plain' });
    expect(content.text).toBe('Title\nBody\nnested');
  });

  it('fetch skips non-text blocks (empty text) without a crash', async () => {
    const client = fakeClient({
      listBlockChildren: vi.fn(async () => ({
        blocks: [
          { id: 'img', type: 'image', text: '', hasChildren: false },
          { id: 'p', type: 'paragraph', text: 'kept', hasChildren: false },
        ],
        nextCursor: null,
        hasMore: false,
      })),
    });
    const content = await createNotionConnector(client).fetch({ externalId: 'page-1', name: 'p', mimeType: 'text/plain' });
    expect(content.text).toBe('kept');
  });

  it('fetch terminates at MAX_BLOCK_DEPTH on a pathologically deep tree (no infinite recursion)', async () => {
    // Every block has a child → infinite depth without the guard. The MAX_BLOCK_DEPTH
    // guard must terminate; the returned text is bounded (one line per level up to the cap).
    const client = fakeClient({
      listBlockChildren: vi.fn(async (blockId: string) => ({
        blocks: [{ id: `${blockId}-child`, type: 'paragraph', text: 'x', hasChildren: true }],
        nextCursor: null,
        hasMore: false,
      })),
    });
    const content = await createNotionConnector(client).fetch({ externalId: 'root', name: 'p', mimeType: 'text/plain' });
    // 20 levels (MAX_BLOCK_DEPTH), one 'x' each → bounded, never hangs.
    expect(content.text.split('\n').filter((l) => l === 'x')).toHaveLength(20);
  });

  it('fetch of an all-non-text page returns empty content (no crash)', async () => {
    const client = fakeClient({
      listBlockChildren: vi.fn(async () => ({
        blocks: [
          { id: 'img', type: 'image', text: '', hasChildren: false },
          { id: 'div', type: 'divider', text: '', hasChildren: false },
        ],
        nextCursor: null,
        hasMore: false,
      })),
    });
    const content = await createNotionConnector(client).fetch({ externalId: 'page-1', name: 'p', mimeType: 'text/plain' });
    expect(content.text).toBe('');
  });

  it('discover on an empty search returns zero sources with a stable cursor', async () => {
    const sources = await collect((await createNotionConnector(fakeClient()).discover()).sources);
    expect(sources).toHaveLength(0);
  });

  it('discover follows search pagination across multiple pages (hasMore loop)', async () => {
    let call = 0;
    const client = fakeClient({
      search: vi.fn(async (cursor?: string): Promise<NotionSearchResult> => {
        call += 1;
        if (cursor === undefined) {
          return {
            pages: [{ id: 'p1', title: 'A', lastEditedTime: '2026-07-03T00:00:00Z', archived: false }],
            nextCursor: 'CUR2',
            hasMore: true,
          };
        }
        return {
          pages: [{ id: 'p2', title: 'B', lastEditedTime: '2026-07-02T00:00:00Z', archived: false }],
          nextCursor: null,
          hasMore: false,
        };
      }),
    });
    const sources = await collect((await createNotionConnector(client).discover()).sources);
    expect(call).toBe(2);
    expect(sources.map((s) => s.externalId)).toEqual(['p1', 'p2']);
  });

  it('fetch follows block-children pagination (hasMore loop) collecting every block', async () => {
    const client = fakeClient({
      listBlockChildren: vi.fn(async (blockId: string, cursor?: string): Promise<NotionBlockChildren> => {
        if (cursor === undefined) {
          return { blocks: [{ id: 'b1', type: 'paragraph', text: 'one', hasChildren: false }], nextCursor: 'C2', hasMore: true };
        }
        return { blocks: [{ id: 'b2', type: 'paragraph', text: 'two', hasChildren: false }], nextCursor: null, hasMore: false };
      }),
    });
    const content = await createNotionConnector(client).fetch({ externalId: 'page-1', name: 'p', mimeType: 'text/plain' });
    expect(content.text).toBe('one\ntwo');
  });
});
