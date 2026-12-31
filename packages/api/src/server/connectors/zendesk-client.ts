/**
 * ROADMAP-v4 M5 (T1.2) — the Zendesk raw-fetch client (the concrete `ZendeskClient`).
 *
 * Calls the Zendesk REST API v2 via stdlib `fetch` (ADR-2 — no `node-zendesk`). Authenticates
 * with a static API token via Basic auth (`{email}/token:{apiToken}`). `fetch` is injectable so
 * the pagination + Basic-auth are unit-tested without a live Zendesk (Dropbox precedent). A
 * non-2xx maps to a typed `ZendeskApiError` (Rule 8).
 */
import { ZendeskApiError, type ZendeskArticle, type ZendeskArticleRef, type ZendeskClient } from './zendesk-connector.js';

interface ArticleSummary {
  readonly id?: number | string;
  readonly title?: string;
  readonly updated_at?: string;
  readonly created_at?: string;
  readonly html_url?: string;
  readonly draft?: boolean;
}
interface ArticlesPage {
  readonly articles?: readonly ArticleSummary[];
  readonly meta?: { readonly has_more?: boolean; readonly after_cursor?: string };
  readonly links?: { readonly next?: string | null };
}
interface ArticleResponse {
  readonly article?: { readonly title?: string; readonly body?: string };
}

export interface ZendeskClientDeps {
  readonly subdomain: string;
  readonly email: string;
  readonly apiToken: string;
  readonly fetchImpl?: typeof fetch;
}

export function createZendeskClient(deps: ZendeskClientDeps): ZendeskClient {
  const doFetch = deps.fetchImpl ?? fetch;
  const base = `https://${deps.subdomain}.zendesk.com/api/v2`;
  // Zendesk API-token Basic auth: base64("{email}/token:{apiToken}").
  const basic = Buffer.from(`${deps.email}/token:${deps.apiToken}`).toString('base64');
  const headers = { Authorization: `Basic ${basic}`, Accept: 'application/json' };

  async function get<T>(url: string): Promise<T> {
    const res = await doFetch(url, { headers });
    if (!res.ok) throw new ZendeskApiError(`zendesk request failed: ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  return {
    async listArticles(): Promise<ZendeskArticleRef[]> {
      const found: ZendeskArticleRef[] = [];
      let url: string | null = `${base}/help_center/articles.json?page[size]=100`;
      while (url != null) {
        const page: ArticlesPage = await get<ArticlesPage>(url);
        if (page.articles === undefined) throw new ZendeskApiError('zendesk sent a list without articles', 0);
        for (const a of page.articles) {
          if (a.id != null) found.push({ id: String(a.id), title: a.title ?? String(a.id), updatedAt: a.updated_at ?? '', origin: { url: a.html_url, createdAt: a.created_at, modifiedAt: a.updated_at, state: a.draft === true ? 'draft' : undefined } });
        }
        // Cursor pagination: follow links.next while has_more.
        url = page.meta?.has_more === true ? (page.links?.next ?? null) : null;
      }
      return found;
    },

    async getArticle(id: string): Promise<ZendeskArticle> {
      const res = await get<ArticleResponse>(`${base}/help_center/articles/${encodeURIComponent(id)}.json`);
      return { title: res.article?.title ?? '', bodyHtml: res.article?.body ?? '' };
    },
  };
}
