/**
 * `RagClient` — the core HTTP client for `@usetheo/rag-sdk`
 * (plan r4-sdk-typescript T1.1/T1.3, ADRs D2/D3/D4).
 *
 * The transport is an injectable `fetch` seam (DIP — architecture.md § 2), so
 * tests assert on the built `Request` with a fake `fetch` and the package keeps
 * ZERO runtime dependencies. `request()` is the single HTTP chokepoint; every
 * resource delegates here.
 */
import { errorFromResponse, RagConnectionError, RagUserAbortError, type ApiErrorBody } from './errors.js';
import { CursorPage, type PageResponse } from './pagination.js';
import { Analytics } from './resources/analytics.js';
import { Answers } from './resources/answers.js';
import { ApiKeys } from './resources/api-keys.js';
import { Chunks } from './resources/chunks.js';
import { Collections } from './resources/collections.js';
import { Connectors } from './resources/connectors.js';
import { Documents } from './resources/documents.js';
import { Elements } from './resources/elements.js';
import { Members } from './resources/members.js';
import { Retrievals } from './resources/retrievals.js';
import { WebhookEndpoints } from './resources/webhooks.js';
import { DEFAULT_MAX_RETRIES, realRetryDeps, withRetry, type RetryDeps } from './retry.js';

/** The subset of the Fetch API the SDK depends on (DIP seam, ADR D2). */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Default API origin (host root, NO `/v1` — route paths carry the version). */
export const DEFAULT_BASE_URL = 'https://api.usetheo.dev';

/** Query parameter values the SDK serializes. */
export type QueryValue = string | number | boolean | null | undefined | readonly (string | number)[];
export type QueryParams = Readonly<Record<string, QueryValue>>;

/** Per-request options. */
export interface RequestOptions {
  readonly query?: QueryParams;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  /** Whether this call is safe to retry. Default: GET true, mutations false. */
  readonly idempotent?: boolean;
}

/** Constructor options for {@link RagClient}. */
export interface RagClientOptions {
  readonly apiKey: string;
  /** API origin (host root). Default {@link DEFAULT_BASE_URL}. Must NOT include `/v1`. */
  readonly baseURL?: string;
  /** Injected transport. Default: global `fetch`. */
  readonly fetch?: FetchLike;
  /** Max retries on 429/5xx/connection. Default {@link DEFAULT_MAX_RETRIES}. */
  readonly maxRetries?: number;
  /** Injectable retry side-effects (sleep/random) — for tests. */
  readonly retryDeps?: RetryDeps;
}

function isAbortError(e: unknown): boolean {
  return (
    (e instanceof Error && e.name === 'AbortError') ||
    (typeof e === 'object' && e !== null && 'name' in e && (e as { name?: unknown }).name === 'AbortError')
  );
}

async function safeJson(res: Response): Promise<ApiErrorBody | undefined> {
  try {
    const text = await res.text();
    if (text.trim() === '') return undefined;
    return JSON.parse(text) as ApiErrorBody;
  } catch {
    return undefined;
  }
}

function applyQuery(url: URL, query: QueryParams | undefined): void {
  if (!query) return;
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue; // EC-4: omit empties
    if (Array.isArray(value)) {
      for (const v of value) url.searchParams.append(key, String(v));
    } else {
      url.searchParams.append(key, String(value));
    }
  }
}

export class RagClient {
  readonly apiKey: string;
  readonly baseURL: string;
  readonly fetch: FetchLike;
  readonly maxRetries: number;
  private readonly retryDeps: RetryDeps;

  // Resource namespaces (ADR D1 / Blueprint § T1).
  readonly collections: Collections;
  readonly connectors: Connectors;
  readonly documents: Documents;
  readonly chunks: Chunks;
  readonly elements: Elements;
  readonly retrievals: Retrievals;
  readonly answers: Answers;
  readonly webhookEndpoints: WebhookEndpoints;
  readonly apiKeys: ApiKeys;
  readonly members: Members;
  readonly analytics: Analytics;

  constructor(opts: RagClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseURL = (opts.baseURL ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetch = opts.fetch ?? ((globalThis as { fetch: FetchLike }).fetch);
    this.maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryDeps = opts.retryDeps ?? realRetryDeps;

    this.collections = new Collections(this);
    this.connectors = new Connectors(this);
    this.documents = new Documents(this);
    this.chunks = new Chunks(this);
    this.elements = new Elements(this);
    this.retrievals = new Retrievals(this);
    this.answers = new Answers(this);
    this.webhookEndpoints = new WebhookEndpoints(this);
    this.apiKeys = new ApiKeys(this);
    this.members = new Members(this);
    this.analytics = new Analytics(this);
  }

  /** Build the `[url, init]` for a call — exposed for testing the request shape. */
  buildRequest(method: string, path: string, opts: RequestOptions = {}): { url: string; init: RequestInit } {
    const url = new URL(this.baseURL + path);
    applyQuery(url, opts.query);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
      ...opts.headers,
    };
    let body: string | FormData | undefined;
    if (opts.body instanceof FormData) {
      body = opts.body; // EC-2: let fetch set the multipart boundary; no Content-Type
    } else if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = body;
    if (opts.signal) init.signal = opts.signal;
    return { url: url.toString(), init };
  }

  /** The single HTTP chokepoint. Throws a typed error on non-2xx / network failure. */
  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const idempotent = opts.idempotent ?? method === 'GET';
    const run = async (): Promise<T> => {
      const { url, init } = this.buildRequest(method, path, opts);
      let res: Response;
      try {
        res = await this.fetch(url, init);
      } catch (e) {
        if (isAbortError(e) || opts.signal?.aborted) throw new RagUserAbortError();
        throw new RagConnectionError('Connection error', e);
      }
      if (!res.ok) throw errorFromResponse(res.status, await safeJson(res), res.headers);
      if (res.status === 204) return undefined as T;
      return (await res.json()) as T;
    };
    const maxRetries = idempotent ? this.maxRetries : 0;
    const retryOpts: { maxRetries: number; deps: RetryDeps; signal?: AbortSignal } = {
      maxRetries,
      deps: this.retryDeps,
    };
    if (opts.signal) retryOpts.signal = opts.signal;
    return withRetry(run, retryOpts);
  }

  get<T>(path: string, opts?: RequestOptions): Promise<T> {
    return this.request<T>('GET', path, opts);
  }
  post<T>(path: string, opts?: RequestOptions): Promise<T> {
    return this.request<T>('POST', path, opts);
  }
  patch<T>(path: string, opts?: RequestOptions): Promise<T> {
    return this.request<T>('PATCH', path, opts);
  }
  delete<T>(path: string, opts?: RequestOptions): Promise<T> {
    return this.request<T>('DELETE', path, opts);
  }

  /** Fetch one page and wrap it as an auto-paginating {@link CursorPage}. */
  async getPage<T>(path: string, query?: QueryParams): Promise<CursorPage<T>> {
    const queryOpts: RequestOptions = query ? { query } : {};
    const page = await this.get<PageResponse<T>>(path, queryOpts);
    const getNext = (cursor: string): Promise<CursorPage<T>> =>
      this.getPage<T>(path, { ...query, cursor });
    return new CursorPage<T>(page, getNext);
  }
}
