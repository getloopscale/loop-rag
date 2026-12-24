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
import { htmlToMarkdown, LoaderError } from 'looprag-core/loaders';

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

/** Reads the body and stops at the limit: a small compressed body can hold a huge text. */
async function readText(res: Response, maxBytes: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = (res.body as ReadableStream<Uint8Array> | null)?.getReader();
  for (let part = await reader?.read(); part?.value !== undefined; part = await reader?.read()) {
    size += part.value.byteLength;
    if (size > maxBytes) {
      await reader?.cancel();
      throw new UrlFetchError('too_large', undefined, `content exceeds ${maxBytes} bytes`);
    }
    chunks.push(part.value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** An address with no text gives nothing to search. Said before anything is written. */
export function emptyUrlResponse(c: Context, content: string): Response | undefined {
  if (content.trim() !== '') return undefined;
  return c.json({ error: 'empty_content', detail: 'the address has no text' }, 422);
}

export async function fetchPinned(
  pinned: PinnedUrl,
  maxBytes: number,
  dnsResolver?: DnsResolver,
  fetchImpl: PinnedFetch = fetchWithPinnedDns,
): Promise<string> {
  // audit #1: pass the handler's resolver so redirect re-validation uses the
  // same DNS view as the initial assertPublicUrlPinned check.
  const res = await fetchImpl(pinned, dnsResolver);
  if (!res.ok) {
    await res.body?.cancel();
    throw new UrlFetchError('upstream_status', res.status, `upstream returned ${res.status}`);
  }
  const contentLength = res.headers.get('content-length');
  if (contentLength !== null && Number(contentLength) > maxBytes) {
    await res.body?.cancel();
    throw new UrlFetchError('too_large', undefined, `body exceeds ${maxBytes} bytes`);
  }
  const text = await readText(res, maxBytes);
  const isHtml = /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(res.headers.get('content-type') ?? '');
  if (!isHtml) return text;
  try {
    return htmlToMarkdown(text, { page: true });
  } catch (err) {
    if (err instanceof LoaderError) throw new UrlFetchError('too_large', undefined, err.message);
    throw err;
  }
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
