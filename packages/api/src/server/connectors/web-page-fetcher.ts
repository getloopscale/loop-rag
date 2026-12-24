/**
 * M16 — the SSRF-safe web page fetcher + robots.txt policy wrapper.
 *
 * `robots-parser` (the RFC 9309 matcher) is QUARANTINED here and `undici` (the IP-pinning
 * Agent) in `pinned-raw-fetch.ts` (ADR-3/ADR-5); the crawler depends on the `PageFetcher` /
 * `RobotsChecker` shapes, and tests inject a fake `RawFetch` — no network, no undici.
 *
 * The security model (ADR-3): `assertPublicUrl` (ipaddr.js range check) runs BEFORE
 * every fetch and on EVERY redirect hop; the production `RawFetch` additionally pins
 * the validated IP via an undici Agent `connect.lookup` (closes the DNS-rebind TOCTOU
 * gap). Redirects are driven manually (`redirect:'manual'`) so each hop is re-checked.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/web-crawler-connector-blueprint.md § 5-6
 */
import robotsParser from 'robots-parser';

import { createUndiciRawFetch, type RawFetch } from './pinned-raw-fetch.js';
import { assertPublicUrl, type HostResolver } from './ssrf-guard.js';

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

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB per page (OOM guard)
const DEFAULT_MAX_REDIRECTS = 5;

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
        reader.releaseLock();
        await body.cancel();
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

/** The production `PageFetcher` bound to a shared SSRF-pinned undici transport. */
export function createUndiciPageFetcher(rawFetch: RawFetch = createUndiciRawFetch()): PageFetcher {
  return { fetchPage: (url: string) => fetchPageVia(url, { rawFetch }) };
}

export { createUndiciRawFetch, pinPublicIp, USER_AGENT, type RawFetch } from './pinned-raw-fetch.js';
