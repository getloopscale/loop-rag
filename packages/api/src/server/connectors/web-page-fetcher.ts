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
import { lookup as dnsLookup } from 'node:dns';

import robotsParser from 'robots-parser';
import { Agent } from 'undici';

import { assertPublicUrl, isPublicIp, SsrfBlockedError, type HostResolver } from './ssrf-guard.js';

export { SsrfBlockedError } from './ssrf-guard.js';

const USER_AGENT = 'LoopKnowledgeBot/1.0 (+https://getloopscale.com/bot)';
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

    const body = await readCapped(res.body, maxBytes);
    return {
      status: res.status,
      contentType,
      body,
      ...(res.headers.get('last-modified') !== null ? { lastModified: res.headers.get('last-modified') as string } : {}),
    };
  }
  throw new Error(`too many redirects (> ${maxRedirects}) starting from ${startUrl}`);
}

/** Stream the body, aborting once cumulative bytes exceed the cap (never trust Content-Length). */
async function readCapped(
  body: Awaited<ReturnType<RawFetch>>['body'],
  maxBytes: number,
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
        throw new Error(`page body too large (> ${maxBytes} bytes)`);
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
  deps: { rawFetch: RawFetch },
): Promise<RobotsChecker> {
  const robotsUrl = new URL('/robots.txt', origin).href;
  let status = 0;
  let text = '';
  try {
    const res = await deps.rawFetch(robotsUrl);
    status = res.status;
    text = res.body === null ? '' : await readCapped(res.body, 512 * 1024);
  } catch {
    status = 599; // treat a fetch failure as a server error → conservative disallow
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
 * Production `RawFetch`: native fetch through an undici Agent whose `connect.lookup`
 * resolves + validates + PINS the IP (defense in depth beyond `assertPublicUrl` — it
 * closes the DNS-rebind TOCTOU window by eliminating fetch's second lookup). Manual
 * redirects (`redirect:'manual'`) + a per-request timeout.
 */
export function createUndiciRawFetch(): RawFetch {
  const agent = new Agent({
    connect: {
      // validate + pin every resolved address before the socket connects.
      lookup: (host, _options, callback) => {
        dnsLookup(host, { all: true }, (err, addresses) => {
          if (err) {
            callback(err, '', 0);
            return;
          }
          const safe = addresses.find((a) => isPublicIp(a.address));
          if (safe === undefined) {
            callback(new SsrfBlockedError(`no public IP for ${host}`, host), '', 0);
            return;
          }
          callback(null, safe.address, safe.family);
        });
      },
    },
  });
  return async (url: string) => {
    // `dispatcher` is an undici extension to RequestInit not in the DOM lib types.
    const init = {
      dispatcher: agent,
      redirect: 'manual',
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      headers: { 'user-agent': USER_AGENT },
    } as unknown as RequestInit;
    const res = await fetch(url, init);
    return {
      status: res.status,
      headers: { get: (n: string) => res.headers.get(n) },
      body: res.body as unknown as Awaited<ReturnType<RawFetch>>['body'],
    };
  };
}

/** The production `PageFetcher` bound to the SSRF-pinned undici transport. */
export function createUndiciPageFetcher(): PageFetcher {
  const rawFetch = createUndiciRawFetch();
  return { fetchPage: (url: string) => fetchPageVia(url, { rawFetch }) };
}

export { USER_AGENT };
