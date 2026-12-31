/**
 * ROADMAP-v4 M5 (T1.2) — the Zendesk connector.
 *
 * Implements the domain `Connector` port over the `ZendeskClient` port (DIP, hermetic-testable).
 * Zendesk is the api-key axis (ADR-1): the credential is a `{subdomain, email, apiToken}` blob
 * (Basic auth). `discover` full-sweeps the Help Center article ids (paginated walk); the M11
 * sha-dedup makes unchanged articles cheap no-ops (S3 model), so no delta cursor (`nextCursor:''`).
 * `fetch` gets one article and composes its title + HTML body → text (via `fileToText`). The
 * `article:{id}` is the stable `external_id`.
 */
import type { Connector, DiscoverResult, SourceContent, SourceOrigin, SourceRef } from 'looprag-core/connectors';

import { fileToText, FileParseError } from '../ingest/file-to-text.js';

import { SourceUnavailableError } from './connector-sync.js';

/** One Help Center article's raw content (title + HTML body). */
export interface ZendeskArticle {
  readonly title: string;
  readonly bodyHtml: string;
}

export interface ZendeskArticleRef {
  readonly id: string;
  readonly title: string;
  /** Empty when Zendesk does not tell. */
  readonly updatedAt: string;
  readonly origin?: SourceOrigin;
}

/** Narrow port over the Zendesk REST API (the DIP boundary; raw-fetch impl in `zendesk-client.ts`). */
export interface ZendeskClient {
  /** Every Help Center article, without its text (paginated walk). */
  listArticles(): Promise<ZendeskArticleRef[]>;
  /** One article's title + HTML body. */
  getArticle(id: string): Promise<ZendeskArticle>;
}

/** The parsed Zendesk connection config (the decrypted credential blob). */
export interface ZendeskConnectorConfig {
  readonly subdomain: string;
  readonly email: string;
  readonly apiToken: string;
}

/** Raised on a Zendesk API failure (401/403/429/5xx) — typed, carries the HTTP status. */
export class ZendeskApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ZendeskApiError';
    this.status = status;
  }
}

/** Parse + validate the decrypted credential blob (fail-fast; one module owns the contract). */
export function parseZendeskConfig(json: string): ZendeskConnectorConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ZendeskApiError('malformed Zendesk credential JSON', 0);
  }
  if (raw === null || typeof raw !== 'object') throw new ZendeskApiError('Zendesk credential is not an object', 0);
  const r = raw as Record<string, unknown>;
  for (const field of ['subdomain', 'email', 'apiToken'] as const) {
    if (typeof r[field] !== 'string' || r[field] === '') throw new ZendeskApiError(`Zendesk credential missing ${field}`, 0);
  }
  return { subdomain: r['subdomain'] as string, email: r['email'] as string, apiToken: r['apiToken'] as string };
}

/** Serialize a config to the credential blob (paired with parseZendeskConfig so they cannot drift). */
export function serializeZendeskConfig(config: ZendeskConnectorConfig): string {
  return JSON.stringify({ subdomain: config.subdomain, email: config.email, apiToken: config.apiToken });
}

const ID_PREFIX = 'article:';

async function* fromArray<T>(items: readonly T[]): AsyncIterable<T> {
  await Promise.resolve(); // satisfy require-await; keeps the AsyncIterable contract
  for (const item of items) yield item;
}

export function createZendeskConnector(client: ZendeskClient): Connector {
  return {
    providerId: 'zendesk',

    async discover(): Promise<DiscoverResult> {
      const articles = await client.listArticles();
      const sources: SourceRef[] = articles.map(({ id, title, updatedAt, origin }) => ({
        externalId: `${ID_PREFIX}${id}`,
        name: title,
        mimeType: 'text/html',
        ...(updatedAt === '' ? {} : { version: updatedAt }),
        ...(origin === undefined ? {} : { origin }),
        removed: false,
      }));
      return { sources: fromArray(sources), nextCursor: '', isComplete: () => true };
    },

    async fetch(ref: SourceRef): Promise<SourceContent> {
      const id = ref.externalId.startsWith(ID_PREFIX) ? ref.externalId.slice(ID_PREFIX.length) : ref.externalId;
      try {
        const article = await client.getArticle(id);
        const body = await fileToText(Buffer.from(article.bodyHtml, 'utf8'), 'text/html', ref.name);
        return { text: `Title: ${article.title}\n\n${body}`, mimeType: 'text/html' };
      } catch (err) {
        if (err instanceof FileParseError) throw new SourceUnavailableError(ref.externalId, err);
        if (err instanceof ZendeskApiError && err.status === 404) throw new SourceUnavailableError(ref.externalId, err);
        throw err;
      }
    },
  };
}
