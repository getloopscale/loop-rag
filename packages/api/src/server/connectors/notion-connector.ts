/**
 * M13 connector (T1.2) — the Notion connector.
 *
 * Implements the domain `Connector` port over a `NotionClient` (DIP — hermetic
 * testable with a fake). Notion has NO `changes` API, so incremental sync uses
 * a `last_edited_time` WATERMARK cursor: `discover` searches sorted by
 * last_edited_time desc and emits pages `>= watermark` (inclusive so the
 * boundary page is re-scanned each run — cheap because M11 re-ingest makes an
 * unchanged re-scan a no-op; EC-1). Content is the recursive block tree
 * flattened to plain text (`rich_text.text.content` only, text-first — EC-2).
 *
 * @see .claude/knowledge-base/discoveries/blueprints/notion-connector-blueprint.md D3/Q5/Q6
 * @see references/llama-index/.../readers/notion/base.py:57-101 (_read_block recursion)
 */
import type {
  Connector,
  DiscoverResult,
  SourceContent,
  SourceRef,
} from 'looprag-core/connectors';

import type { NotionClient } from './notion-client.js';

/** Max recursion depth for nested blocks (guards against pathological trees). */
const MAX_BLOCK_DEPTH = 20;

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve();
  for (const item of items) yield item;
}

export function createNotionConnector(client: NotionClient): Connector {
  return {
    providerId: 'notion',

    async discover(cursor?: string): Promise<DiscoverResult> {
      const watermark = cursor ?? '';
      const sources: SourceRef[] = [];
      let newest = watermark;
      let pageCursor: string | undefined;
      // Search is sorted last_edited_time DESC; walk pages until we drop below
      // the watermark, collecting pages >= watermark (inclusive overlap).
      while (true) {
        const res = await client.search(pageCursor);
        for (const page of res.pages) {
          if (watermark !== '' && page.lastEditedTime < watermark) {
            // Sorted desc → everything after this is older; stop.
            return { sources: fromArray(sources), nextCursor: newest };
          }
          if (page.lastEditedTime > newest) newest = page.lastEditedTime;
          sources.push({
            externalId: page.id,
            name: page.title,
            mimeType: 'text/plain',
            modifiedTime: page.lastEditedTime,
            ...(page.origin === undefined ? {} : { origin: page.origin }),
            version: page.lastEditedTime,
            removed: page.archived,
          });
        }
        if (!res.hasMore || res.nextCursor === null) break;
        pageCursor = res.nextCursor;
      }
      return { sources: fromArray(sources), nextCursor: newest, isComplete: () => watermark === '' };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      const text = await readBlockTree(client, ref.externalId, 0);
      return { text: text.trim(), mimeType: 'text/plain' };
    },
  };
}

/** Recursively read a block's children and flatten to plain text. */
async function readBlockTree(client: NotionClient, blockId: string, depth: number): Promise<string> {
  if (depth >= MAX_BLOCK_DEPTH) return '';
  const parts: string[] = [];
  let cursor: string | undefined;
  while (true) {
    const res = await client.listBlockChildren(blockId, cursor);
    for (const block of res.blocks) {
      if (block.text !== '') parts.push(block.text);
      if (block.hasChildren) {
        const child = await readBlockTree(client, block.id, depth + 1);
        if (child !== '') parts.push(child);
      }
      // Non-text blocks (image/file/embed) have empty text → skipped (EC-2).
    }
    if (!res.hasMore || res.nextCursor === null) break;
    cursor = res.nextCursor;
  }
  return parts.join('\n');
}
