/**
 * M18 connector (T4.2) — the Jira connector.
 *
 * Implements the domain `Connector` port over the `JiraClient` (DIP, hermetic-testable).
 * Incremental sync tracks a single `fields.updated` watermark stored as a JSON `{since}`
 * cursor. `discover` enumerates issues via JQL (`order by updated asc`, or
 * `updated >= "{since}" order by updated asc` when incremental), emitting one `SourceRef`
 * per issue (`externalId`=immutable issue id, `name`=issue key); `fetch` assembles the
 * summary + `adfToText(description)` + each `adfToText(comment)` into one text unit. A
 * throttle (429/5xx) is bounded-retried honoring `Retry-After`; a deleted issue (404
 * skippable) becomes a per-source `SourceUnavailableError`; a fatal token error fails the
 * whole run fail-closed.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/atlassian-connector-blueprint.md § 4-5
 */
import type { Connector, DiscoverResult, SourceContent, SourceRef } from '@usetheo/rag/connectors';

import { adfToText } from './adf-to-text.js';
import { AtlassianApiError } from './atlassian-error.js';
import { SourceUnavailableError } from './connector-sync.js';
import { type JiraClient } from './jira-client.js';

/** Injected sleep + retry bound (deterministic in tests). */
export interface JiraConnectorDeps {
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxRetries?: number;
}

/** A `{since: watermark}` cursor. Empty/unparseable/non-object → undefined (first sync). */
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

export function createJiraConnector(client: JiraClient, deps: JiraConnectorDeps = {}): Connector {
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
    providerId: 'jira',

    async discover(cursor?: string): Promise<DiscoverResult> {
      const since = parseSince(cursor);
      const jql = since !== undefined
        ? `updated >= "${since}" order by updated asc`
        : 'order by updated asc';

      const sources: SourceRef[] = [];
      let newest = since;
      let pageToken: string | undefined;
      for (;;) {
        const page = await withRetry(() => client.searchIssues({ jql, ...(pageToken !== undefined ? { nextPageToken: pageToken } : {}) }));
        for (const issue of page.issues) {
          sources.push({
            externalId: issue.id, // immutable id — stable across key renames
            name: issue.key,
            mimeType: 'text/plain',
            ...(issue.updated !== '' ? { modifiedTime: issue.updated } : {}),
            removed: false,
          });
          if (issue.updated !== '' && (newest === undefined || issue.updated > newest)) newest = issue.updated;
        }
        if (page.nextPageToken === '') break;
        pageToken = page.nextPageToken;
      }

      const nextCursor = newest !== undefined ? JSON.stringify({ since: newest }) : (cursor ?? '');
      return { sources: fromArray(sources), nextCursor };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      // fetch by the human key (name) when present, else the id (external_id).
      const key = ref.name !== '' ? ref.name : ref.externalId;
      let issue;
      try {
        issue = await withRetry(() => client.getIssue(key));
      } catch (err) {
        if (err instanceof AtlassianApiError && err.skippable) {
          throw new SourceUnavailableError(ref.externalId, err);
        }
        throw err;
      }
      // Assemble summary + description + comments into one readable text unit.
      const parts = [issue.summary, adfToText(issue.description), ...issue.comments.map(adfToText)];
      const text = parts.filter((p) => p !== '').join('\n\n');
      return { text, mimeType: 'text/plain' };
    },
  };
}
