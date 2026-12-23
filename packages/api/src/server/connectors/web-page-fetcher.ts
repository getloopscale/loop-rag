/**
 * M16 — the SSRF-safe web page fetcher + robots.txt policy wrapper.
 *
 * `undici` (the IP-pinning Agent) and `robots-parser` (the RFC 9309 matcher) are
 * QUARANTINED here (ADR-3/ADR-5); the crawler depends on the `PageFetcher` /
 * `RobotsChecker` shapes, and tests inject a fake `RawFetch` — no network, no undici.
 *
 * The security model (ADR-3): `assertPublicUrl` (ipaddr.js range check) runs BEFORE
 * every fetch and on EVERY redirect hop; the production `RawFetch` additionally pins
 * the validated IP via an undici Agent `connect.lookup` (closes the DNS-rebind TOCTOU
 * gap). Redirects are driven manually (`redirect:'manual'`) so each hop is re-checked.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/web-crawler-connector-blueprint.md § 5-6
 */
import { Readable } from 'node:stream';

import robotsParser from 'robots-parser';
import { Agent } from 'undici';

import { assertPublicUrl, defaultResolve, isPublicIp, SsrfBlockedError, type HostResolver } from './ssrf-guard.js';

export { SsrfBlockedError } from './ssrf-guard.js';

/** A page whose body exceeded the byte cap — typed so the crawler can skip it (not abort). */
export class PageTooLargeError extends Error {
  readonly url: string;
  constructor(url: string, cap: number) {
    super(`page body too large (> ${cap} bytes): ${url}`);
    this.name = 'PageTooLargeError';
    this.url = url;
  }
}

/** A page whose redirect chain exceeded the hop cap — typed so the crawler can skip it. */
export class TooManyRedirectsError extends Error {
  readonly url: string;
  constructor(url: string, cap: number) {
    super(`too many redirects (> ${cap}): ${url}`);
    this.name = 'TooManyRedirectsError';
    this.url = url;
  }
}

const USER_AGENT = 'LoopRagBot/1.0 (+https://getloopscale.com/bot)';
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB per page (OOM guard)
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 10_000;

/** A minimal fetch-like transport (native fetch in prod; a fake in tests). */
export type RawFetch = (url: string) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  body: {
    getReader(): { read(): Promise<{ done: boolean; value: Uint8Array | undefined }>; releaseLock(): void };
    cancel(): Promise<void>;
  } | null;
}>;

/** A fetched page (only when it is 2xx `text/html`). */
export interface FetchedPage {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
  readonly lastModified?: string;
}

/** The DIP port the crawler depends on. */
export interface PageFetcher {
  fetchPage(url: string): Promise<FetchedPage | null>;
}

/** RFC 9309 policy for one origin. */
export interface RobotsChecker {
  isAllowed(url: string): boolean;
}

interface FetchPageOpts {
  readonly rawFetch: RawFetch;
  readonly resolve?: HostResolver;
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
}

/**
 * Fetch one page: SSRF-guard the URL, follow redirects MANUALLY (re-guarding each
 * hop), enforce a `text/html` content-type gate (non-HTML → `null`) and a streamed
 * byte cap. Returns the page text, or `null` when it is not HTML.
 */
export async function fetchPageVia(startUrl: string, opts: FetchPageOpts): Promise<FetchedPage | null> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  let url = startUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    // guard EVERY hop (incl. the seed) — omit `resolve` when unset (exactOptionalPropertyTypes).
    await assertPublicUrl(url, opts.resolve !== undefined ? { resolve: opts.resolve } : {});
    const res = await opts.rawFetch(url);

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      await res.body?.cancel();
      if (loc === null) return null; // a redirect with no Location — nothing to follow
      url = new URL(loc, url).href; // resolve a relative redirect; re-guarded next iteration
      continue;
    }

    if (res.status < 200 || res.status >= 300) {
      await res.body?.cancel();
      return { status: res.status, contentType: res.headers.get('content-type') ?? '', body: '' };
    }

    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().startsWith('text/html')) {
      await res.body?.cancel();
      return null; // non-HTML — skip (binary/pdf/etc.)
    }

    const body = await readCapped(res.body, maxBytes, url);
    return {
      status: res.status,
      contentType,
      body,
      ...(res.headers.get('last-modified') !== null ? { lastModified: res.headers.get('last-modified') as string } : {}),
    };
  }
  throw new TooManyRedirectsError(startUrl, maxRedirects);
}

/** Stream the body, aborting once cumulative bytes exceed the cap (never trust Content-Length). */
async function readCapped(
  body: Awaited<ReturnType<RawFetch>>['body'],
  maxBytes: number,
  url = '',
): Promise<string> {
  if (body === null) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || value === undefined) break;
      received += value.byteLength;
      if (received > maxBytes) {
        throw new PageTooLargeError(url, maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf-8');
}

/**
 * Fetch + parse an origin's robots.txt. 2xx → honor; 404 → allow-all; any other
 * status / error → disallow-all (conservative — RFC 9309 server-error handling).
 */
export async function createRobotsChecker(
  origin: string,
  userAgent: string,
  deps: { rawFetch: RawFetch; resolve?: HostResolver },
): Promise<RobotsChecker> {
  const robotsUrl = new URL('/robots.txt', origin).href;
  let status = 0;
  let text = '';
  try {
    // SSRF-guard the robots.txt fetch too (parity with page fetches) — the very
    // first origin request of a sweep must not skip the strict guard.
    await assertPublicUrl(robotsUrl, deps.resolve !== undefined ? { resolve: deps.resolve } : {});
    const res = await deps.rawFetch(robotsUrl);
    status = res.status;
    text = res.body === null ? '' : await readCapped(res.body, 512 * 1024);
  } catch {
    status = 599; // treat a fetch/guard failure as a server error → conservative disallow
  }
  if (status === 404) {
    return { isAllowed: () => true }; // no robots.txt ⇒ allow all
  }
  if (status < 200 || status >= 300) {
    return { isAllowed: () => false }; // 5xx/other ⇒ conservative disallow all
  }
  const parsed = robotsParser(robotsUrl, text);
  return {
    isAllowed: (url: string) => parsed.isAllowed(url, userAgent) ?? true,
  };
}

/**
 * The undici `connect.lookup` callback: resolve the host, reject if ANY resolved
 * address is non-public (mirrors `assertPublicUrl`'s strict mixed-record policy), and
 * PIN a validated public address (closes the DNS-rebind TOCTOU — fetch does no second
 * lookup). Injectable resolver for hermetic tests. Pure of `fetch`.
 */
export async function pinPublicIp(
  host: string,
  resolve: HostResolver,
): Promise<{ address: string; family: number }> {
  const answers = await resolve(host);
  if (answers.length === 0) {
    throw new SsrfBlockedError(`host does not resolve: ${host}`, host);
  }
  // strict: reject if ANY answer is non-public (a mixed public+private record set).
  for (const { address } of answers) {
    if (!isPublicIp(address)) {
      throw new SsrfBlockedError(`host resolves to a non-public IP (${address}): ${host}`, host);
    }
  }
  const first = answers[0]!;
  return { address: first.address, family: first.family ?? (first.address.includes(':') ? 6 : 4) };
}

/**
 * Production `RawFetch`: native fetch through an undici Agent whose `connect.lookup`
 * resolves + validates + PINS the IP (defense in depth beyond `assertPublicUrl` — it
 * closes the DNS-rebind TOCTOU window by eliminating fetch's second lookup). Manual
 * redirects (`redirect:'manual'`) + a per-request timeout. The resolver is injectable
 * for hermetic tests of the pinning callback.
 */
export function createUndiciRawFetch(deps: { resolve?: HostResolver; timeoutMs?: number } = {}): RawFetch {
  const resolve = deps.resolve ?? defaultResolve;
  const agent = new Agent({
    connect: {
      // undici 8.x expects the net.connect `lookup` callback in ARRAY form
      // (`cb(err, [{ address, family }])`); the legacy dns.lookup
      // `cb(err, address, family)` surfaces as "Invalid IP address: undefined".
      lookup: (host, _options, callback) => {
        pinPublicIp(host, resolve).then(
          ({ address, family }) => callback(null, [{ address, family }]),
          (err: Error) => callback(err, []),
        );
      },
    },
  });
  return async (url: string) => {
    const u = new URL(url);
    // Use undici's OWN Dispatcher.request — NOT the Node global `fetch`, and NOT undici's
    // `fetch`. A userland-undici Agent handed to the Node built-in fetch throws
    // "invalid onRequestStart method" (cross-version handler mismatch); importing undici's
    // own `fetch` pulls in its CacheStorage, which needs Node ≥ 22.13
    // (`webidl.util.markAsUncloneable`) and crashes the worker on 22.12. `request()` has
    // NEITHER problem and still routes through the SSRF-pinned Agent. Redirects are NOT
    // auto-followed (`fetchPageVia` drives them via the 3xx branch).
    const res = await agent.request({
      origin: u.origin,
      path: u.pathname + u.search,
      method: 'GET',
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    return {
      status: res.statusCode,
      headers: {
        get: (n: string) => {
          const v = res.headers[n.toLowerCase()];
          return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
        },
      },
      body: Readable.toWeb(res.body) as unknown as Awaited<ReturnType<RawFetch>>['body'],
    };
  };
}

/** The production `PageFetcher` bound to a shared SSRF-pinned undici transport. */
export function createUndiciPageFetcher(rawFetch: RawFetch = createUndiciRawFetch()): PageFetcher {
  return { fetchPage: (url: string) => fetchPageVia(url, { rawFetch }) };
}

export { USER_AGENT };
