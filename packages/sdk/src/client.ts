/**
 * `RagClient` — the core HTTP client for `looprag`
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
import { Trash } from './resources/trash.js';
import { Questions } from './resources/questions.js';
import { Usage } from './resources/usage.js';
import { WebhookEndpoints } from './resources/webhooks.js';
import { Wiki } from './resources/wiki.js';
import { DEFAULT_MAX_RETRIES, realRetryDeps, withRetry, type RetryDeps } from './retry.js';

/** The subset of the Fetch API the SDK depends on (DIP seam, ADR D2). */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** LoopRag on the LoopScale platform, which serves each `/v1/...` of LoopRag under `/v1/rag/...`. */
export const DEFAULT_BASE_URL = 'https://api.getloopscale.com/v1/rag';

/** An address with a version in its path, such as the one of the platform. */
const HAS_VERSION = /^[^?#]*?:\/\/[^/]+\/(?:.*\/)?v1(?:\/|$)/;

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
  /**
   * v9-M3 T0.3 — per-request override of the client's default timeout, in ms.
   * `null` DISABLES it for this call: used by the SSE streaming path, which is
   * long-lived by design and would be truncated mid-stream by any per-request
   * ceiling. Absent → the client's `timeoutMs`.
   */
  readonly timeoutMs?: number | null;
}

/**
 * Default per-attempt request timeout, in ms.
 *
 * Deliberately GENEROUS, and aligned with the server's own `/v1/answers` ceiling
 * (`LOOPRAG_ANSWER_DEADLINE_MS`, default 300000): the SDK must not give up on a
 * request the API is still legitimately serving, and `/v1/answers` with
 * `self_check` / `corrective` enabled is by far the slowest call in the surface.
 * A deployment that lowers the server deadline should lower this too.
 *
 * It is a PER-ATTEMPT clock, not a total budget — `withRetry` re-invokes `run()`,
 * which rebuilds the request, so total wall time is bounded by
 * `(maxRetries + 1) × timeoutMs + backoff`. A tighter default is deliberately NOT
 * guessed here; the per-provider latency data that would justify one is v9-M3 T1.2.
 */
export const DEFAULT_TIMEOUT_MS = 300_000; // 5 min

/**
 * Combine the caller's signal with the timeout signal. Returns the single signal
 * when only one exists, so a caller passing `signal` to a timeout-disabled call
 * still gets their own object through untouched.
 *
 * `AbortSignal.any` / `AbortSignal.timeout` are stdlib (Node >= 20.3; the package
 * declares `engines.node >= 20.6.0`) — `parsimony-ladder.md` rung 2. Unlike the
 * server-side deadline in `looprag-api`, there is nothing to clear here: the
 * timer `AbortSignal.timeout` arms is unref'd, so it never holds the event loop
 * open, and `buildRequest`'s `{url, init}` return shape is a tested public seam
 * that has no room for a disposal handle.
 */
function mergeSignals(caller?: AbortSignal, timeout?: AbortSignal): AbortSignal | undefined {
  if (caller === undefined) return timeout;
  if (timeout === undefined) return caller;
  return AbortSignal.any([caller, timeout]);
}

/** Constructor options for {@link RagClient}. */
export interface RagClientOptions {
  readonly apiKey: string;
  /**
   * Default {@link DEFAULT_BASE_URL}, the LoopScale platform. For a LoopRag of your own, its address
   * without `/v1`, such as `http://localhost:8787`.
   */
  readonly baseURL?: string;
  /** Injected transport. Default: global `fetch`. */
  readonly fetch?: FetchLike;
  /** Max retries on 429/5xx/connection. Default {@link DEFAULT_MAX_RETRIES}. */
  readonly maxRetries?: number;
  /** Injectable retry side-effects (sleep/random) — for tests. */
  readonly retryDeps?: RetryDeps;
  /**
   * v9-M3 T0.3 — per-attempt request timeout, in ms. Default
   * {@link DEFAULT_TIMEOUT_MS}. Must be a positive finite number; to disable the
   * timeout for a single call, pass `timeoutMs: null` in that call's
   * {@link RequestOptions} instead.
   */
  readonly timeoutMs?: number;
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
  /** v9-M3 T0.3 — per-attempt request timeout in ms (see {@link DEFAULT_TIMEOUT_MS}). */
  readonly timeoutMs: number;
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
  readonly wiki: Wiki;
  readonly trash: Trash;
  readonly questions: Questions;
  readonly usage: Usage;

  constructor(opts: RagClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseURL = (opts.baseURL ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetch = opts.fetch ?? ((globalThis as { fetch: FetchLike }).fetch);
    this.maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
    // Fail fast at the boundary (`error-handling.md § 2`): a 0 / negative / NaN
    // timeout must be a loud typed error naming the option, never silently coerced
    // — coercing 0 would abort every request the instant it is built.
    if (opts.timeoutMs !== undefined && (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0)) {
      throw new TypeError(
        `RagClient: timeoutMs must be a positive, finite number of milliseconds (received ${String(opts.timeoutMs)}). ` +
          'To disable the timeout for one call, pass `timeoutMs: null` in that request\'s options.',
      );
    }
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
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
    this.wiki = new Wiki(this);
    this.trash = new Trash(this);
    this.questions = new Questions(this);
    this.usage = new Usage(this);
  }

  /** Build the `[url, init]` for a call — exposed for testing the request shape. */
  buildRequest(method: string, path: string, opts: RequestOptions = {}): { url: string; init: RequestInit } {
    const url = new URL(this.baseURL + (HAS_VERSION.test(this.baseURL) ? path.replace(/^\/v1(?=\/)/, '') : path));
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
    // v9-M3 T0.3 — the default is applied HERE rather than in `request()` so the
    // tested public seam reflects what actually goes on the wire, and so each retry
    // attempt gets a FRESH clock for free: `withRetry` re-invokes `run()`, which
    // calls `buildRequest` again. A single shared timeout signal would leave
    // attempt 2 starting already-expired.
    const budgetMs = opts.timeoutMs === undefined ? this.timeoutMs : opts.timeoutMs;
    const timeoutSignal = budgetMs === null ? undefined : AbortSignal.timeout(budgetMs);
    // The caller's signal is MERGED, never replaced — no existing explicit
    // cancellation behaviour changes.
    const signal = mergeSignals(opts.signal, timeoutSignal);
    if (signal !== undefined) init.signal = signal;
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
  put<T>(path: string, opts?: RequestOptions): Promise<T> {
    return this.request<T>('PUT', path, opts);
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
