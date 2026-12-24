/**
 * Issue #68 — URL-fetch typed-error boundary for the document-ingest handlers.
 *
 * A failing server-side URL fetch (network/TLS/DNS/timeout, non-2xx upstream, or
 * an oversized body) is a TYPED error mapped to the correct HTTP status — never
 * an unhandled `TypeError: fetch failed` that reaches Hono's onError → 500
 * (`rules/error-handling.md` §2). Extracted from `documents.ts` so the fetch
 * concern lives behind a single cohesive surface (SRP) that both URL handlers
 * (`POST /v1/documents/url`, `PUT /v1/documents/:id/url`) share.
 */
import type { Context } from 'hono';
import { htmlToMarkdown } from 'looprag-core/loaders';

import { createJsonLogger } from '../shared/logger.js';
import {
  fetchWithPinnedDns,
  type DnsResolver,
  type PinnedUrl,
} from '../webhooks/url-safety.js';

/** Structured logger for URL-fetch failures (issue #68 observability). */
const docLog = createJsonLogger();

/**
 * Typed boundary error for a failed server-side URL fetch. Mirrors
 * `UrlSafetyError` (webhooks/url-safety.ts): a discriminating `kind` lets the
 * handler map the failure to the correct HTTP status instead of leaking a raw
 * `TypeError: fetch failed`.
 */
export class UrlFetchError extends Error {
  readonly kind: 'network' | 'upstream_status' | 'too_large';
  readonly status: number | undefined;
  readonly detail: string | undefined;
  constructor(kind: 'network' | 'upstream_status' | 'too_large', status?: number, detail?: string) {
    super(`URL fetch failed: ${kind}${status !== undefined ? ` (${status})` : ''}${detail !== undefined ? ` — ${detail}` : ''}`);
    Object.setPrototypeOf(this, UrlFetchError.prototype);
    this.name = 'UrlFetchError';
    this.kind = kind;
    this.status = status;
    this.detail = detail;
  }
}

/** The DNS-pinned fetch primitive; injectable so `fetchPinned` is unit-testable without network. */
type PinnedFetch = (pinned: PinnedUrl, resolver: DnsResolver | undefined) => Promise<Response>;

export async function fetchPinned(
  pinned: PinnedUrl,
  maxBytes: number,
  dnsResolver?: DnsResolver,
  fetchImpl: PinnedFetch = fetchWithPinnedDns,
): Promise<string> {
  // audit #1: pass the handler's resolver so redirect re-validation uses the
  // same DNS view as the initial assertPublicUrlPinned check.
  const res = await fetchImpl(pinned, dnsResolver);
  if (!res.ok) throw new UrlFetchError('upstream_status', res.status, `upstream returned ${res.status}`);
  const contentLength = res.headers.get('content-length');
  if (contentLength !== null && Number(contentLength) > maxBytes) {
    throw new UrlFetchError('too_large', undefined, `body exceeds ${maxBytes} bytes`);
  }
  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new UrlFetchError('too_large', undefined, `content exceeds ${maxBytes} bytes`);
  }
  const isHtml = /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(res.headers.get('content-type') ?? '');
  return isHtml ? htmlToMarkdown(text, { page: true }) : text;
}

/**
 * Single fetch entry for the URL-ingest handlers: runs the injected `fetcher`
 * (test seam) or the DNS-pinned `fetchPinned`, and converts ANY thrown error
 * into a typed `UrlFetchError` (a network/undici rejection → `kind: 'network'`).
 * The handlers wrap this in `try/catch(UrlFetchError)` — a failing upstream can
 * never become an unhandled 500 (issue #68). DRY: replaces the duplicated
 * `deps.fetcher ? … : fetchPinned(…)` branch at both call-sites.
 */
export async function fetchDocumentContent(
  fetcher: ((url: string) => Promise<string>) | undefined,
  pinned: PinnedUrl,
  safeUrl: URL,
  maxBytes: number,
  dnsResolver?: DnsResolver,
): Promise<string> {
  try {
    return fetcher ? await fetcher(safeUrl.toString()) : await fetchPinned(pinned, maxBytes, dnsResolver);
  } catch (err) {
    if (err instanceof UrlFetchError) throw err;
    throw new UrlFetchError('network', undefined, err instanceof Error ? err.message : String(err));
  }
}

/**
 * Map a `UrlFetchError` to the typed HTTP response (issue #68). Shared by both
 * URL handlers. Logs the failure with context server-side (error-handling.md §3
 * step 5) so a `network`-coerced failure stays diagnosable even though the raw
 * inner message is NOT echoed to the client (opaque, mirrors app.onError).
 */
export function urlFetchErrorResponse(c: Context, err: UrlFetchError, safeUrl: URL): Response {
  docLog.warn(
    { url: safeUrl.toString(), kind: err.kind, upstream_status: err.status, detail: err.detail },
    'documents.url.fetch_failed',
  );
  if (err.kind === 'too_large') {
    return c.json({ error: 'url_content_too_large', detail: err.detail }, 413);
  }
  // `upstream_status`/`too_large` details are controlled strings and safe to
  // return; a `network` detail is a raw inner error message → keep it opaque.
  const detail = err.kind === 'upstream_status' ? err.detail : 'the source URL could not be fetched';
  return c.json(
    { error: 'url_fetch_failed', ...(err.status !== undefined ? { upstream_status: err.status } : {}), detail },
    502,
  );
}
