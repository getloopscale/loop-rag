/**
 * M18 (T3.1) — the raw-REST Confluence Cloud client (read surface: content search +
 * single-page body).
 *
 * Raw `fetch` (blueprint ADR-6 / Rule 9) behind a `ConfluenceClient` port (DIP,
 * hermetic-testable). Cloud REST is addressed per-site at
 * `https://api.atlassian.com/ex/confluence/{cloudId}/wiki/rest/api/…`; the cloudId is
 * resolved LAZILY (ADR-5) from the access token on the first call and cached. Pages are
 * enumerated via CQL search (`/content/search`, cursor pagination through `_links.next`)
 * and fetched with `expand=body.export_view.value` (server-rendered HTML — ADR-3).
 * Failures map to the shared typed `AtlassianApiError` (401/403 fatal, 404 skippable,
 * 429/5xx retryable).
 *
 * @see .claude/knowledge-base/discoveries/blueprints/atlassian-connector-blueprint.md § 4
 */
import type { SourceOrigin } from 'looprag-core/connectors';

import { resolveCloudId, type AtlassianSite } from './atlassian-cloudid.js';
import { atlassianError, type AtlassianFetch } from './atlassian-error.js';

const DEFAULT_LIMIT = 100;
const CONFLUENCE_BASE = 'https://api.atlassian.com/ex/confluence';

/** A Confluence page (the fields M18 consumes for discover). */
export interface ConfluencePage {
  readonly id: string;
  readonly title: string;
  /** RFC3339 last-modified (`version.when`) — the incremental watermark. */
  readonly lastModified: string;
  readonly origin?: SourceOrigin;
}

/** Narrow port over the Confluence read API (the DIP boundary). */
export interface ConfluenceClient {
  /** One page of a CQL content search (cursor-paginated); expands `version` for the watermark. */
  searchPages(opts: { cql: string; cursor?: string }): Promise<{ pages: ConfluencePage[]; nextCursor: string }>;
  /** The `export_view` (server-rendered HTML) body of one page. */
  getPageBody(id: string): Promise<string>;
}

interface SearchEnvelope {
  readonly results?: {
    id?: string;
    title?: string;
    version?: { when?: string };
    space?: { name?: string; key?: string };
    history?: { createdDate?: string; createdBy?: { displayName?: string } };
    _links?: { webui?: string };
  }[];
  readonly _links?: { next?: string; base?: string };
}

interface PageEnvelope {
  readonly body?: { export_view?: { value?: string } };
}

/** Extract the opaque `cursor=` token from a Confluence `_links.next` relative URL. */
function nextCursorFrom(next: string | undefined): string {
  if (next === undefined || !next.includes('cursor=')) return '';
  const raw = next.split('cursor=')[1]?.split('&')[0] ?? '';
  return decodeURIComponent(raw);
}

export function createConfluenceClient(accessToken: string, fetchImpl?: AtlassianFetch): ConfluenceClient {
  const doFetch: AtlassianFetch = fetchImpl ?? globalThis.fetch;
  let site: AtlassianSite | undefined; // lazily resolved + cached (ADR-5)

  async function base(): Promise<string> {
    site ??= await resolveCloudId(doFetch, accessToken);
    // cloudId is a server-supplied UUID; encode it defensively so it stays a single path segment.
    return `${CONFLUENCE_BASE}/${encodeURIComponent(site.cloudId)}/wiki/rest/api`;
  }

  /** GET a Confluence path + validate the HTTP status (single choke point). */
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
    async searchPages(opts: { cql: string; cursor?: string }): Promise<{ pages: ConfluencePage[]; nextCursor: string }> {
      const params = new URLSearchParams({ cql: opts.cql, limit: String(DEFAULT_LIMIT), expand: 'version,space,history' });
      if (opts.cursor !== undefined && opts.cursor !== '') params.set('cursor', opts.cursor);
      const body = (await call(`/content/search?${params.toString()}`)) as SearchEnvelope;
      if (body.results === undefined) throw new Error('confluence sent a list without results');
      const pages: ConfluencePage[] = body.results
        .filter((r): r is typeof r & { id: string } => typeof r.id === 'string')
        .map((r) => ({
          id: r.id,
          title: r.title ?? r.id,
          lastModified: r.version?.when ?? '',
          origin: {
            url: body._links?.base !== undefined && r._links?.webui !== undefined ? `${body._links.base}${r._links.webui}` : undefined,
            path: r.space?.name ?? r.space?.key,
            author: r.history?.createdBy?.displayName,
            createdAt: r.history?.createdDate,
          },
        }));
      return { pages, nextCursor: nextCursorFrom(body._links?.next) };
    },

    async getPageBody(id: string): Promise<string> {
      const body = (await call(`/content/${encodeURIComponent(id)}?expand=body.export_view.value`)) as PageEnvelope;
      return body.body?.export_view?.value ?? '';
    },
  };
}
