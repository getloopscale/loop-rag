import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import { createUndiciRawFetch, type RawFetch } from './pinned-raw-fetch.js';

let server: Server | undefined;
afterEach(() => server?.close());

/** An IP in the address needs no lookup, so the request reaches the local server. */
async function request(listener: RequestListener): ReturnType<RawFetch> {
  server = createServer(listener);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return createUndiciRawFetch()(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
}

async function get(listener: RequestListener): Promise<string> {
  const res = await request(listener);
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
    await expect(get((_req, res) => res.setHeader('content-encoding', 'zstd').end('bytes'))).rejects.toMatchObject({ code: 'UNSUPPORTED_ENCODING' });
  });

  // An error with no listener ends the process, and the runner reports it as an unhandled one.
  it.each([
    ['a small body', (n: number) => 'x'.repeat(n), 219],
    ['a body still being sent', (n: number) => 'x'.repeat(n), 5_000_000],
  ])('can be closed without reading %s', async (_name, body, size) => {
    for (let i = 0; i < 10; i++) {
      const res = await request((_req, reply) => reply.writeHead(301, { location: '/next' }).end(body(size)));
      await res.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, 5));
      server?.close();
    }
  });

  it('closes a compressed body without reading it', async () => {
    const res = await request((_req, reply) => reply.writeHead(301, { 'content-encoding': 'gzip' }).end(gzipSync('x'.repeat(100_000))));
    await res.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  it('fails when the compressed body is broken', async () => {
    await expect(get((_req, res) => res.setHeader('content-encoding', 'gzip').end('not gzip'))).rejects.toThrow();
  });
});
