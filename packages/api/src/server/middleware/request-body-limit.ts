/**
 * #321 — request body limit for every route. Without one, a single request could hand
 * a handler an arbitrarily large body to buffer and parse.
 *
 * The default sits above the largest legitimate body: a document upload or raw-content
 * ingest carries up to `MAX_RAW_CONTENT_BYTES` (10 MiB by default), and JSON escaping or
 * multipart framing adds to that. Twice the content cap leaves room for both.
 *
 * Not `hono/body-limit`: for a body without `Content-Length` it rebuilds the request with
 * `new Request(raw, init)`, which drops the lazy `signal` of `@hono/node-server`, so a
 * client disconnect no longer reaches the answer pipeline (v9-M3 T0.2).
 */
import type { Context, MiddlewareHandler } from 'hono';

import { MAX_RAW_CONTENT_BYTES } from '../handlers/_internal/helpers.js';

/** Default request body limit in bytes; `LOOPRAG_MAX_REQUEST_BODY_BYTES` overrides it. */
export const MAX_REQUEST_BODY_BYTES = Number(
  process.env['LOOPRAG_MAX_REQUEST_BODY_BYTES'] ?? 2 * MAX_RAW_CONTENT_BYTES,
);

function tooLarge(c: Context, maxBytes: number): Response {
  return c.json({ error: 'request_body_too_large', detail: `request body exceeds ${maxBytes} bytes` }, 413);
}

/** The declared length, or undefined when the header is absent, unusable, or overridden
 * by `Transfer-Encoding` (which takes precedence in HTTP/1.1). */
function declaredLength(headers: Headers): number | undefined {
  const value = headers.get('content-length');
  if (value === null || headers.has('transfer-encoding')) return undefined;
  const length = Number(value);
  return Number.isSafeInteger(length) && length >= 0 ? length : undefined;
}

/** Refuse a body over `maxBytes` with `413 {"error":"request_body_too_large"}`, before
 * any handler reads it. A declared `Content-Length` is checked without reading; a body
 * without one is read and counted, and the handler gets the bytes read. */
export function requestBodyLimit(maxBytes: number = MAX_REQUEST_BODY_BYTES): MiddlewareHandler {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new Error(`request body limit must be a positive number of bytes, got ${String(maxBytes)}`);
  }
  return async (c, next) => {
    const raw = c.req.raw;
    if (raw.body === null) return next();

    const declared = declaredLength(raw.headers);
    if (declared !== undefined) return declared > maxBytes ? tooLarge(c, maxBytes) : next();

    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader: ReadableStreamDefaultReader<Uint8Array> = raw.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return tooLarge(c, maxBytes);
      }
      chunks.push(value);
    }
    const replaced = new Request(raw.url, {
      method: raw.method,
      headers: raw.headers,
      body: new Blob(chunks),
      duplex: 'half',
    });
    // Delegate instead of copying: reading `raw.signal` here would create the node-server
    // AbortController for every request, and `new Request(raw)` would drop it.
    Object.defineProperty(replaced, 'signal', { configurable: true, get: () => raw.signal });
    c.req.raw = replaced;
    return next();
  };
}
