/**
 * M18 (T4.1) — the raw-REST Jira Cloud client (read surface: JQL issue search + single
 * issue).
 *
 * Raw `fetch` (blueprint ADR-6 / Rule 9) behind a `JiraClient` port (DIP, hermetic-
 * testable). Cloud REST is addressed per-site at
 * `https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/…`; the cloudId is resolved
 * LAZILY (ADR-5) and cached. Issues are enumerated incrementally via JQL search
 * (`/search/jql`, cursor pagination through `nextPageToken`) returning the immutable
 * `id` + human `key` + `fields.updated` watermark; a single issue's content (summary +
 * ADF description + ADF comments) is fetched by key. Failures map to the shared typed
 * `AtlassianApiError` (401/403 fatal, 404 skippable, 429/5xx retryable).
 *
 * @see .claude/knowledge-base/discoveries/blueprints/atlassian-connector-blueprint.md § 4
 */
import type { SourceOrigin } from 'looprag-core/connectors';

import { type AdfNode } from './adf-to-text.js';
import { resolveCloudId, type AtlassianSite } from './atlassian-cloudid.js';
import { atlassianError, type AtlassianFetch } from './atlassian-error.js';

const DEFAULT_MAX_RESULTS = 100;
const JIRA_BASE = 'https://api.atlassian.com/ex/jira';

/** A Jira issue header (the fields M18 consumes for discover). */
export interface JiraIssueRef {
  /** The immutable numeric id — the stable `external_id`. */
  readonly id: string;
  /** The human key (`PROJ-123`) — used for the display name + issue URLs. */
  readonly key: string;
  /** RFC3339 `fields.updated` — the incremental watermark. */
  readonly updated: string;
  readonly origin?: SourceOrigin;
}

/** A Jira issue's content (summary + ADF description + ADF comment bodies). */
export interface JiraIssueContent {
  readonly summary: string;
  readonly description: AdfNode | string | null;
  readonly comments: (AdfNode | string)[];
}

/** Narrow port over the Jira read API (the DIP boundary). */
export interface JiraClient {
  /** One page of a JQL search (cursor-paginated via `nextPageToken`); returns issue headers. */
  searchIssues(opts: { jql: string; nextPageToken?: string }): Promise<{ issues: JiraIssueRef[]; nextPageToken: string }>;
  /** One issue's content (summary + ADF description + ADF comments) by key/id. */
  getIssue(key: string): Promise<JiraIssueContent>;
}

interface IssueHeader {
  readonly updated?: string;
  readonly created?: string;
  readonly status?: { name?: string } | null;
  readonly creator?: { displayName?: string } | null;
  readonly project?: { name?: string } | null;
}

interface SearchEnvelope {
  readonly issues?: { id?: string; key?: string; fields?: IssueHeader }[];
  readonly nextPageToken?: string;
}

interface IssueEnvelope {
  readonly fields?: {
    summary?: string;
    description?: AdfNode | string | null;
    comment?: { comments?: { body?: AdfNode | string }[] };
  };
}

export function createJiraClient(accessToken: string, fetchImpl?: AtlassianFetch): JiraClient {
  const doFetch: AtlassianFetch = fetchImpl ?? globalThis.fetch;
  let site: AtlassianSite | undefined; // lazily resolved + cached (ADR-5)

  async function base(): Promise<string> {
    site ??= await resolveCloudId(doFetch, accessToken);
    // cloudId is a server-supplied UUID; encode it defensively so it stays a single path segment.
    return `${JIRA_BASE}/${encodeURIComponent(site.cloudId)}/rest/api/3`;
  }

  async function call(path: string): Promise<unknown> {
    const url = `${await base()}${path}`;
    const res = await doFetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (res.status < 200 || res.status >= 300) {
      throw atlassianError(res.status, `GET ${path}`, res.headers);
    }
    return res.json();
  }

  return {
    async searchIssues(opts: { jql: string; nextPageToken?: string }): Promise<{ issues: JiraIssueRef[]; nextPageToken: string }> {
      const params = new URLSearchParams({ jql: opts.jql, fields: 'updated,created,status,creator,project', maxResults: String(DEFAULT_MAX_RESULTS) });
      if (opts.nextPageToken !== undefined && opts.nextPageToken !== '') params.set('nextPageToken', opts.nextPageToken);
      const body = (await call(`/search/jql?${params.toString()}`)) as SearchEnvelope;
      if (body.issues === undefined) throw new Error('jira sent a list without issues');
      const issues: JiraIssueRef[] = body.issues
        .filter((i): i is typeof i & { id: string } => typeof i.id === 'string')
        .map(({ id, key = id, fields }) => ({
          id,
          key,
          updated: fields?.updated ?? '',
          origin: {
            url: site === undefined || site.baseUrl === '' ? undefined : `${site.baseUrl}/browse/${key}`,
            path: fields?.project?.name,
            author: fields?.creator?.displayName,
            createdAt: fields?.created,
            state: fields?.status?.name,
          },
        }));
      return { issues, nextPageToken: body.nextPageToken ?? '' };
    },

    async getIssue(key: string): Promise<JiraIssueContent> {
      const body = (await call(`/issue/${encodeURIComponent(key)}?fields=summary,description,comment`)) as IssueEnvelope;
      const f = body.fields ?? {};
      return {
        summary: f.summary ?? '',
        description: f.description ?? null,
        comments: (f.comment?.comments ?? []).map((c) => c.body ?? ''),
      };
    },
  };
}
