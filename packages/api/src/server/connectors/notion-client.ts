/**
 * M13 connector (T1.1) — the raw-REST Notion client.
 *
 * Notion's read surface is 3 endpoints, so a thin `fetch` wrapper is used
 * (blueprint D2 — `@notionhq/client` rejected as heavier for 3 calls; `fetch`
 * is a platform primitive, Rule 9 rung 3). Every call carries the required
 * `notion-version: 2022-06-28` header + Bearer auth. A 429/5xx is mapped to a
 * typed `NotionApiError` (Unbreakable Rule 8 — never a bare crash).
 *
 * @see references/nango/packages/providers/providers.yaml:13872 (notion-version, header auth)
 * @see references/llama-index/.../readers/notion/base.py:12,14 (endpoints)
 */
import type { SourceOrigin } from 'looprag-core/connectors';

const NOTION_VERSION = '2022-06-28';
const SEARCH_URL = 'https://api.notion.com/v1/search';
const BLOCK_CHILDREN_URL = 'https://api.notion.com/v1/blocks';

/** A Notion page as returned by `search`. */
export interface NotionPage {
  readonly id: string;
  readonly title: string;
  readonly lastEditedTime: string;
  readonly origin?: SourceOrigin;
  readonly archived: boolean;
}

/** A page of search results + the pagination cursor. */
export interface NotionSearchResult {
  readonly pages: NotionPage[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

/** A Notion block (recursive — `hasChildren` drives descent). */
export interface NotionBlock {
  readonly id: string;
  readonly type: string;
  readonly text: string;
  readonly hasChildren: boolean;
}

/** A page of block children + the pagination cursor. */
export interface NotionBlockChildren {
  readonly blocks: NotionBlock[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

/** Raised on a Notion API failure (401/429/5xx) — typed, never a bare crash. */
export class NotionApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'NotionApiError';
    this.status = status;
  }
}

/** Narrow port over the Notion REST API (the DIP boundary; DriveClient analogue). */
export interface NotionClient {
  /** Search all pages, sorted by last_edited_time descending; cursor-paginated. */
  search(cursor?: string): Promise<NotionSearchResult>;
  /** List a block's (page's) children; cursor-paginated. */
  listBlockChildren(blockId: string, cursor?: string): Promise<NotionBlockChildren>;
}

/** Flatten a Notion `rich_text` array to plain text (`text.content` only). */
function richTextToPlain(richText: unknown): string {
  if (!Array.isArray(richText)) return '';
  return richText
    .map((rt) => {
      const r = rt as { text?: { content?: string } };
      return r.text?.content ?? '';
    })
    .join('');
}

/** Extract the page title from a Notion page's `properties` (best-effort). */
function extractTitle(page: { properties?: Record<string, unknown> }): string {
  const props = page.properties ?? {};
  for (const value of Object.values(props)) {
    const v = value as { type?: string; title?: unknown };
    if (v.type === 'title') return richTextToPlain(v.title) || 'Untitled';
  }
  return 'Untitled';
}

export type NotionFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/**
 * Build a Notion client bound to an access token. `fetchImpl` is injected for
 * hermetic tests (defaults to the platform `fetch`).
 */
/** A list that did not come is not an empty one. */
function listOf(data: Record<string, unknown>): unknown[] {
  if (!Array.isArray(data['results'])) throw new Error('notion sent a list without results');
  return data['results'];
}

export function createNotionClient(accessToken: string, fetchImpl?: NotionFetch): NotionClient {
  const doFetch: NotionFetch = fetchImpl ?? (globalThis.fetch);
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Notion-Version': NOTION_VERSION,
    'Content-Type': 'application/json',
  };

  async function call(url: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
    const res = await doFetch(url, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      throw new NotionApiError(`Notion API error (${res.status})`, res.status);
    }
    return (await res.json()) as Record<string, unknown>;
  }

  return {
    async search(cursor?: string): Promise<NotionSearchResult> {
      const data = await call(SEARCH_URL, 'POST', {
        filter: { property: 'object', value: 'page' },
        sort: { timestamp: 'last_edited_time', direction: 'descending' },
        page_size: 100,
        ...(cursor !== undefined ? { start_cursor: cursor } : {}),
      });
      const results = listOf(data);
      const pages: NotionPage[] = results.map((r) => {
        const p = r as {
          id: string;
          last_edited_time?: string;
          created_time?: string;
          url?: string;
          archived?: boolean;
          properties?: Record<string, unknown>;
        };
        return {
          id: p.id,
          title: extractTitle(p),
          lastEditedTime: p.last_edited_time ?? '',
          origin: { url: p.url, createdAt: p.created_time },
          archived: p.archived ?? false,
        };
      });
      return {
        pages,
        nextCursor: (data['next_cursor'] as string | null) ?? null,
        hasMore: (data['has_more'] as boolean) ?? false,
      };
    },

    async listBlockChildren(blockId: string, cursor?: string): Promise<NotionBlockChildren> {
      // Encode path/query segments (defense-in-depth: ids/cursors are Notion-issued,
      // but a stray '?'/'#'/space must never corrupt the URL — CWE-20 hygiene).
      const url = `${BLOCK_CHILDREN_URL}/${encodeURIComponent(blockId)}/children${cursor !== undefined ? `?start_cursor=${encodeURIComponent(cursor)}` : ''}`;
      const data = await call(url, 'GET');
      const results = listOf(data);
      const blocks: NotionBlock[] = results.map((r) => {
        const b = r as { id: string; type: string; has_children?: boolean } & Record<string, unknown>;
        const typeObj = b[b.type] as { rich_text?: unknown } | undefined;
        return {
          id: b.id,
          type: b.type,
          text: richTextToPlain(typeObj?.rich_text),
          hasChildren: b.has_children ?? false,
        };
      });
      return {
        blocks,
        nextCursor: (data['next_cursor'] as string | null) ?? null,
        hasMore: (data['has_more'] as boolean) ?? false,
      };
    },
  };
}
