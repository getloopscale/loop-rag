/**
 * M18 (T4.1) — JiraClient adapter unit tests (hermetic, injected fetch).
 * Proves: lazy-cached cloudId, JQL search + nextPageToken pagination, getIssue (summary +
 * ADF description + ADF comments), and the typed error taxonomy.
 */
import { describe, expect, it, vi } from 'vitest';

import { type AtlassianFetch } from './atlassian-error.js';
import { createJiraClient } from './jira-client.js';

function fakeFetch(handler: (url: string) => { status?: number; headers?: Record<string, string>; body: unknown }): AtlassianFetch {
  return vi.fn(async (url: string) => {
    const r = url.includes('accessible-resources')
      ? { status: 200, headers: {}, body: [{ id: 'cid', url: 'https://acme.atlassian.net' }] }
      : handler(url);
    const headers = new Map(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    return { status: r.status ?? 200, headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null }, json: async () => r.body };
  });
}

const TOKEN = 'atlassian-access-token';

describe('JiraClient', () => {
  it('searches issues and paginates via nextPageToken', async () => {
    const fetchImpl = fakeFetch((url) =>
      url.includes('nextPageToken=TOK2')
        ? { body: { issues: [{ id: '2', key: 'P-2', fields: { updated: '2026-02-02T00:00:00Z' } }] } }
        : { body: { issues: [{ id: '1', key: 'P-1', fields: { updated: '2026-01-01T00:00:00Z' } }], nextPageToken: 'TOK2' } },
    );
    const client = createJiraClient(TOKEN, fetchImpl);
    const first = await client.searchIssues({ jql: 'order by updated asc' });
    expect(first.issues).toMatchObject([{ id: '1', key: 'P-1', updated: '2026-01-01T00:00:00Z' }]);
    expect(first.nextPageToken).toBe('TOK2');
    const second = await client.searchIssues({ jql: 'order by updated asc', nextPageToken: 'TOK2' });
    expect(second.issues[0]!.id).toBe('2');
    expect(second.nextPageToken).toBe('');
  });

  it('fetches an issue (summary + ADF description + ADF comments)', async () => {
    const client = createJiraClient(TOKEN, fakeFetch(() => ({
      body: {
        fields: {
          summary: 'A bug',
          description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'desc' }] }] },
          comment: { comments: [{ body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'c1' }] }] } }] },
        },
      },
    })));
    const issue = await client.getIssue('P-1');
    expect(issue.summary).toBe('A bug');
    expect(issue.description).toMatchObject({ type: 'doc' });
    expect(issue.comments).toHaveLength(1);
  });

  it('resolves the cloudId once and caches it across calls', async () => {
    const fetchImpl = fakeFetch(() => ({ body: { issues: [] } }));
    const client = createJiraClient(TOKEN, fetchImpl);
    await client.searchIssues({ jql: 'x' });
    await client.searchIssues({ jql: 'y' });
    const calls = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string);
    expect(calls.filter((u) => u.includes('accessible-resources')).length).toBe(1);
    expect(calls.some((u) => u.includes('/ex/jira/cid/rest/api/3/search/jql'))).toBe(true);
  });

  // NEGATIVE — the typed error taxonomy (one behavior per test, testing.md §3).
  it('maps a 401 to a FATAL error', async () => {
    await expect(createJiraClient(TOKEN, fakeFetch(() => ({ status: 401, body: {} }))).searchIssues({ jql: 'x' }))
      .rejects.toMatchObject({ name: 'AtlassianApiError', fatal: true, retryable: false });
  });

  it('maps a 403 (permission lost) to a FATAL error', async () => {
    await expect(createJiraClient(TOKEN, fakeFetch(() => ({ status: 403, body: {} }))).searchIssues({ jql: 'x' }))
      .rejects.toMatchObject({ name: 'AtlassianApiError', fatal: true, retryable: false });
  });

  it('maps a 404 to a SKIPPABLE error', async () => {
    await expect(createJiraClient(TOKEN, fakeFetch(() => ({ status: 404, body: {} }))).getIssue('gone'))
      .rejects.toMatchObject({ name: 'AtlassianApiError', skippable: true });
  });

  it('maps a 429 to a RETRYABLE error with Retry-After', async () => {
    await expect(createJiraClient(TOKEN, fakeFetch(() => ({ status: 429, headers: { 'retry-after': '2' }, body: {} }))).searchIssues({ jql: 'x' }))
      .rejects.toMatchObject({ name: 'AtlassianApiError', retryable: true, retryAfter: 2 });
  });

  it('maps a 5xx (Atlassian outage) to a RETRYABLE error', async () => {
    await expect(createJiraClient(TOKEN, fakeFetch(() => ({ status: 503, body: {} }))).getIssue('P-1'))
      .rejects.toMatchObject({ name: 'AtlassianApiError', retryable: true });
  });
});
