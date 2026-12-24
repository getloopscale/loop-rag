/**
 * The outbound GET that connects only to a public address it has checked. Used by the web
 * crawler and by ingestion from a URL. It has no `robots-parser`: the types of that package do
 * not resolve in the packages that compile this file through the API.
 */
import { pipeline, type Readable, type Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

import { Agent } from 'undici';

import { defaultResolve, isPublicIp, SsrfBlockedError, type HostResolver } from './ssrf-guard.js';

export const USER_AGENT = 'LoopRagBot/1.0 (+https://getloopscale.com/bot)';
const DEFAULT_TIMEOUT_MS = 10_000;

/** `request` of undici does not undo a compression, and some servers compress without being asked. */
const DECODERS: ReadonlyMap<string, () => Transform> = new Map<string, () => Transform>([
  ['gzip', createGunzip],
  ['x-gzip', createGunzip],
  ['deflate', createInflate],
  ['br', createBrotliDecompress],
]);

/** A server answered with a compression this cannot read. The crawler skips a page by its `code`. */
class UnsupportedEncodingError extends Error {
  readonly code = 'UNSUPPORTED_ENCODING';
  constructor(encoding: string) {
    super(`unsupported content-encoding: ${encoding}`);
    this.name = 'UnsupportedEncodingError';
  }
}

/**
 * The body as a web stream. `Readable.toWeb` throws outside of any promise when the stream is
 * cancelled while it ends, as in a redirect with a body, and that ends the process.
 */
function toWebStream(body: Readable): ReadableStream<Uint8Array> {
  // Whoever reads the stream gets the error. When nobody reads it, an error needs a listener too.
  body.on('error', () => undefined);
  const parts = body[Symbol.asyncIterator]() as AsyncIterator<Uint8Array>;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const part = await parts.next();
        if (part.done === true) controller.close();
        else controller.enqueue(new Uint8Array(part.value));
      },
      cancel() {
        body.destroy();
      },
    },
    // Reads only when asked.
    { highWaterMark: 0 },
  );
}

function decoded(body: Readable, encoding: string): Readable {
  if (encoding === '' || encoding === 'identity') return body;
  const decoder = DECODERS.get(encoding)?.();
  if (decoder === undefined) {
    body.on('error', () => undefined).destroy();
    throw new UnsupportedEncodingError(encoding);
  }
  // A failure on either side ends the decoder with the error, and whoever reads it gets the error.
  return pipeline(body, decoder, () => undefined);
}

/** A minimal fetch-like transport (native fetch in prod; a fake in tests). */
export type RawFetch = (url: string) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  body: {
    getReader(): { read(): Promise<{ done: boolean; value: Uint8Array | undefined }>; releaseLock(): void };
    cancel(): Promise<void>;
  } | null;
}>;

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
      headers: { 'user-agent': USER_AGENT, 'accept-encoding': 'identity' },
      signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    const body = decoded(res.body, String(res.headers['content-encoding'] ?? '').trim().toLowerCase());
    return {
      status: res.statusCode,
      headers: {
        get: (n: string) => {
          const v = res.headers[n.toLowerCase()];
          return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
        },
      },
      body: toWebStream(body) as unknown as Awaited<ReturnType<RawFetch>>['body'],
    };
  };
}
