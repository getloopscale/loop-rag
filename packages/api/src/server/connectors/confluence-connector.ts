/**
 * M18 connector (T3.2) — the Confluence connector.
 *
 * Implements the domain `Connector` port over the `ConfluenceClient` (DIP, hermetic-
 * testable). Incremental sync tracks a single `lastModified` watermark stored as a JSON
 * `{since}` cursor (M14 cursor-map shape, defensively parsed). `discover` enumerates pages
 * via CQL (`type=page order by lastModified asc`, or `… and lastModified >= "{since}"` when
 * incremental), emitting one `SourceRef` per page (`externalId`=page id, `mimeType`=text/html);
 * `fetch` pulls the page's `export_view` HTML and flattens it with the shared `fileToText`
 * (ADR-3). A throttle (429/5xx) is retried a bounded number of times honoring `Retry-After`;
 * a deleted page (404 skippable) becomes a per-source `SourceUnavailableError`; a fatal token
 * error fails the whole run fail-closed.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/atlassian-connector-blueprint.md § 4-5
 */
import type { Connector, DiscoverResult, SourceContent, SourceRef } from '@usetheo/rag/connectors';

import { fileToText } from '../ingest/file-to-text.js';

import { AtlassianApiError } from './atlassian-error.js';
import { type ConfluenceClient } from './confluence-client.js';
import { SourceUnavailableError } from './connector-sync.js';

/** Injected sleep + retry bound (deterministic in tests). */
export interface ConfluenceConnectorDeps {
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxRetries?: number;
}

/** A `{since: watermark}` cursor. Empty/unparseable/non-object → `{}` (first sync). */
function parseSince(cursor: string | undefined): string | undefined {
  if (cursor === undefined || cursor === '') return undefined;
  try {
    const parsed: unknown = JSON.parse(cursor);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const since = (parsed as Record<string, unknown>)['since'];
      if (typeof since === 'string' && since !== '') return since;
    }
  } catch {
    /* fall through to first-sync */
  }
  return undefined;
}

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve();
  for (const item of items) yield item;
}

export function createConfluenceConnector(client: ConfluenceClient, deps: ConfluenceConnectorDeps = {}): Connector {
  const sleep = deps.sleep ?? ((ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)));
  const maxRetries = deps.maxRetries ?? 4;

  async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof AtlassianApiError && err.retryable && attempt < maxRetries) {
          await sleep(err.retryAfter * 1000);
          continue;
        }
        throw err;
      }
    }
  }

  return {
    providerId: 'confluence',

    async discover(cursor?: string): Promise<DiscoverResult> {
      const since = parseSince(cursor);
      // CQL: all pages on first sync; incremental filters by the watermark. Ascending so a
      // partial failure leaves the watermark on the last fully-drained page.
      const cql = since !== undefined
        ? `type=page and lastModified >= "${since}" order by lastModified asc`
        : 'type=page order by lastModified asc';

      const sources: SourceRef[] = [];
      let newest = since;
      let pageCursor: string | undefined;
      for (;;) {
        const page = await withRetry(() => client.searchPages({ cql, ...(pageCursor !== undefined ? { cursor: pageCursor } : {}) }));
        for (const p of page.pages) {
          sources.push({
            externalId: p.id,
            name: p.title,
            mimeType: 'text/html',
            ...(p.lastModified !== '' ? { modifiedTime: p.lastModified } : {}),
            removed: false,
          });
          if (p.lastModified !== '' && (newest === undefined || p.lastModified > newest)) newest = p.lastModified;
        }
        if (page.nextCursor === '') break;
        pageCursor = page.nextCursor;
      }

      const nextCursor = newest !== undefined ? JSON.stringify({ since: newest }) : (cursor ?? '');
      return { sources: fromArray(sources), nextCursor };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      let html: string;
      try {
        html = await withRetry(() => client.getPageBody(ref.externalId));
      } catch (err) {
        // A deleted page / lost permission (404 skippable) → per-source skip; fatal token
        // errors and non-skippable failures propagate and fail the run closed.
        if (err instanceof AtlassianApiError && err.skippable) {
          throw new SourceUnavailableError(ref.externalId, err);
        }
        throw err;
      }
      const text = await fileToText(Buffer.from(html, 'utf-8'), 'text/html', ref.name);
      return { text, mimeType: 'text/plain' };
    },
  };
}
