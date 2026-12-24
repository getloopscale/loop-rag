import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import { createUndiciRawFetch } from './pinned-raw-fetch.js';

let server: Server | undefined;
afterEach(() => server?.close());

/** An IP in the address needs no lookup, so the request reaches the local server. */
async function get(listener: RequestListener): Promise<string> {
  server = createServer(listener);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const res = await createUndiciRawFetch()(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  return new Response(res.body as unknown as ReadableStream<Uint8Array>).text();
}

describe('createUndiciRawFetch', () => {
  it.each([
    ['gzip', gzipSync],
    ['x-gzip', gzipSync],
    ['deflate', deflateSync],
    ['br', brotliCompressSync],
  ])('reads a body the server compressed with %s', async (encoding, compress) => {
    const text = await get((_req, res) => res.setHeader('content-encoding', encoding).end(compress(Buffer.from('30 days'))));
    expect(text).toBe('30 days');
  });

  it('refuses a compression it cannot read, and does not store its bytes', async () => {
    await expect(get((_req, res) => res.setHeader('content-encoding', 'zstd').end('bytes'))).rejects.toThrow(/zstd/);
  });

  it('fails when the compressed body is broken', async () => {
    await expect(get((_req, res) => res.setHeader('content-encoding', 'gzip').end('not gzip'))).rejects.toThrow();
  });
});
