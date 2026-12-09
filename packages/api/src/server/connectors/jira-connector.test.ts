/**
 * M18 (T4.2) — JiraConnector unit tests (hermetic, fake JiraClient).
 * Proves: first discover emits refs + watermark, incremental JQL, fetch (summary + ADF
 * description + ADF comments → text), bounded retry, per-source skip on a deleted issue,
 * fail-closed on a fatal token error.
 */
import { describe, expect, it, vi } from 'vitest';

import type { SourceRef } from 'looprag-core/connectors';

import { AtlassianApiError } from './atlassian-error.js';
import { type JiraClient, type JiraIssueRef, type JiraIssueContent } from './jira-client.js';
import { createJiraConnector } from './jira-connector.js';
import { SourceUnavailableError } from './connector-sync.js';

function fakeClient(over: Partial<JiraClient> = {}): JiraClient {
  return {
    searchIssues: vi.fn(async () => ({ issues: [] as JiraIssueRef[], nextPageToken: '' })),
    getIssue: vi.fn(async (): Promise<JiraIssueContent> => ({ summary: 's', description: null, comments: [] })),
    ...over,
  };
}

async function collect(sources: AsyncIterable<SourceRef>): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for await (const s of sources) out.push(s);
  return out;
}

const noSleep = { sleep: async (): Promise<void> => undefined };

function apiError(status: number): AtlassianApiError {
  return new AtlassianApiError({
    status, detail: 't',
    fatal: status === 401 || status === 403, skippable: status === 404, retryable: status === 429 || status >= 500,
    retryAfter: 1,
  });
}

describe('JiraConnector', () => {
  it('first discover emits a ref per issue (external_id=id, name=key) and advances the watermark', async () => {
    const searchIssues = vi.fn(async () => ({
      issues: [
        { id: '10', key: 'P-1', updated: '2026-01-01T00:00:00Z' },
        { id: '20', key: 'P-2', updated: '2026-04-04T00:00:00Z' },
      ] as JiraIssueRef[],
      nextPageToken: '',
    }));
    const conn = createJiraConnector(fakeClient({ searchIssues }), noSleep);
    const { sources, nextCursor } = await conn.discover();
    const refs = await collect(sources);
    expect(refs.map((r) => r.externalId)).toEqual(['10', '20']);
    expect(refs.map((r) => r.name)).toEqual(['P-1', 'P-2']);
    expect(JSON.parse(nextCursor)).toEqual({ since: '2026-04-04T00:00:00Z' });
    expect(searchIssues).toHaveBeenCalledWith({ jql: 'order by updated asc' });
  });

  it('incremental discover filters by the watermark in JQL', async () => {
    const searchIssues = vi.fn(async () => ({ issues: [] as JiraIssueRef[], nextPageToken: '' }));
    const conn = createJiraConnector(fakeClient({ searchIssues }), noSleep);
    await conn.discover(JSON.stringify({ since: '2026-02-02T00:00:00Z' }));
    expect(searchIssues).toHaveBeenCalledWith({ jql: 'updated >= "2026-02-02T00:00:00Z" order by updated asc' });
  });

  it('paginates a search across nextPageToken pages', async () => {
    const searchIssues = vi.fn(async (opts: { nextPageToken?: string }) =>
      opts.nextPageToken === 'T2'
        ? { issues: [{ id: '3', key: 'P-3', updated: '2026-01-01T00:00:00Z' }] as JiraIssueRef[], nextPageToken: '' }
        : { issues: [{ id: '1', key: 'P-1', updated: '2026-01-01T00:00:00Z' }] as JiraIssueRef[], nextPageToken: 'T2' },
    );
    const conn = createJiraConnector(fakeClient({ searchIssues }), noSleep);
    const refs = await collect((await conn.discover()).sources);
    expect(refs.map((r) => r.externalId).sort()).toEqual(['1', '3']);
  });

  it('fetch assembles summary + ADF description + ADF comments into text', async () => {
    const getIssue = vi.fn(async (): Promise<JiraIssueContent> => ({
      summary: 'Login broken',
      description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'cannot log in' }] }] },
      comments: [{ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'reproduced' }] }] }],
    }));
    const conn = createJiraConnector(fakeClient({ getIssue }), noSleep);
    const content = await conn.fetch({ externalId: '10', name: 'P-1', mimeType: 'text/plain' });
    expect(content.text).toBe('Login broken\n\ncannot log in\n\nreproduced');
    expect(getIssue).toHaveBeenCalledWith('10'); // fetched by the IMMUTABLE id (rename-resilient), not the key
  });

  it('fetch tolerates a null description and no comments', async () => {
    const getIssue = vi.fn(async (): Promise<JiraIssueContent> => ({ summary: 'just a title', description: null, comments: [] }));
    const conn = createJiraConnector(fakeClient({ getIssue }), noSleep);
    const content = await conn.fetch({ externalId: '10', name: 'P-1', mimeType: 'text/plain' });
    expect(content.text).toBe('just a title');
  });

  // NEGATIVE — bounded retry then success; persistent 429 propagates.
  it('bounded-retries a 429 then succeeds', async () => {
    let calls = 0;
    const searchIssues = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw apiError(429);
      return { issues: [{ id: '1', key: 'P-1', updated: '2026-01-01T00:00:00Z' }] as JiraIssueRef[], nextPageToken: '' };
    });
    const conn = createJiraConnector(fakeClient({ searchIssues }), noSleep);
    expect((await collect((await conn.discover()).sources)).map((r) => r.externalId)).toEqual(['1']);
    expect(calls).toBe(2);
  });

  // NEGATIVE — a deleted issue (404) at fetch → per-source SourceUnavailableError.
  it('fetch throws SourceUnavailableError on a deleted issue (404)', async () => {
    const getIssue = vi.fn(async () => { throw apiError(404); });
    const conn = createJiraConnector(fakeClient({ getIssue }), noSleep);
    await expect(conn.fetch({ externalId: '99', name: 'P-99', mimeType: 'text/plain' })).rejects.toBeInstanceOf(SourceUnavailableError);
  });

  // NEGATIVE — a fatal token error (401) fails the whole run closed.
  it('discover fails closed on a fatal token error (401)', async () => {
    const searchIssues = vi.fn(async () => { throw apiError(401); });
    const conn = createJiraConnector(fakeClient({ searchIssues }), noSleep);
    await expect(conn.discover()).rejects.toMatchObject({ name: 'AtlassianApiError', fatal: true });
  });
});
