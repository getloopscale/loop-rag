/**
 * Unit tests for assertPublicUrl SSRF guard (T2.5 / EC-1 absorbed). Plan
 * declares 8 tests; this file ships all 8 verbatim per plan TDD section.
 *
 * @see EC-1 (SSRF risk on unvalidated fetch(body.url))
 * @see OWASP A10 (Server-Side Request Forgery)
 */
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  assertPublicUrl,
  assertPublicUrlPinned,
  fetchWithPinnedDns,
  UrlSafetyError,
} from './url-safety.js';
import type { DnsResolver, PinnedRequest, PinnedUrl } from './url-safety.js';

/** Fake resolver — returns whatever the test injects. */
function fakeResolver(v4: string[], v6: string[] = []): DnsResolver {
  return {
    resolve4: async () => v4,
    resolve6: async () => v6,
  };
}

describe('assertPublicUrl', () => {
  it('rejects loopback 127.0.0.1 (IP literal)', async () => {
    await expect(assertPublicUrl('http://127.0.0.1/foo')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
  });

  it('rejects AWS metadata 169.254.169.254 (link-local IP literal)', async () => {
    await expect(
      assertPublicUrl('http://169.254.169.254/latest/meta-data/'),
    ).rejects.toBeInstanceOf(UrlSafetyError);
  });

  it('rejects RFC 1918 192.168.x.x (IP literal)', async () => {
    await expect(assertPublicUrl('http://192.168.1.1/')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
  });

  it('rejects RFC 1918 10.x.x.x (IP literal)', async () => {
    await expect(assertPublicUrl('http://10.0.0.1/')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
  });

  it('rejects RFC 1918 172.16-31.x.x range (IP literal)', async () => {
    for (const second of [16, 20, 25, 31]) {
      await expect(
        assertPublicUrl(`http://172.${second}.0.1/`),
      ).rejects.toBeInstanceOf(UrlSafetyError);
    }
  });

  it('rejects non-http schemes (file://, javascript:, data:)', async () => {
    await expect(assertPublicUrl('file:///etc/passwd')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
    await expect(assertPublicUrl('javascript:alert(1)')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
    await expect(assertPublicUrl('data:text/plain,foo')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
  });

  it('accepts a public HTTPS URL whose hostname resolves to a public IP', async () => {
    const resolver = fakeResolver(['8.8.8.8']);
    const result = await assertPublicUrl(
      'https://example.com/docs/sample.pdf',
      resolver,
    );
    expect(result).toBeInstanceOf(URL);
    expect(result.hostname).toBe('example.com');
  });

  it('rejects a hostname that resolves to a mix of public and private IPs (any private = reject)', async () => {
    const resolver = fakeResolver(['8.8.8.8', '192.168.1.1']);
    await expect(
      assertPublicUrl('https://mixed.example.com/', resolver),
    ).rejects.toBeInstanceOf(UrlSafetyError);
  });

  // F-dom-1 BLOCKER: IPv4-mapped IPv6 (::ffff:/96) bypass
  it('F-dom-1 BLOCKER: rejects IPv4-mapped IPv6 wrapping loopback (::ffff:127.0.0.1)', async () => {
    await expect(assertPublicUrl('http://[::ffff:127.0.0.1]/')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
  });

  it('F-dom-1 BLOCKER: rejects IPv4-mapped IPv6 wrapping loopback (::ffff:7f00:1 hex form)', async () => {
    await expect(assertPublicUrl('http://[::ffff:7f00:1]/')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
  });

  it('F-dom-1 BLOCKER: rejects IPv4-mapped IPv6 wrapping AWS IMDS (::ffff:a9fe:a9fe)', async () => {
    await expect(assertPublicUrl('http://[::ffff:a9fe:a9fe]/')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
  });

  it('F-dom-1 BLOCKER: rejects IPv4-mapped IPv6 wrapping RFC 1918 (::ffff:c0a8:101)', async () => {
    await expect(assertPublicUrl('http://[::ffff:c0a8:101]/')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
  });

  it.each(['::', '::1', '::7f00:1', 'fe80::1', 'fec0::1', 'fc00::1', '64:ff9b::7f00:1', '2002:7f00:1::'])(
    'rejects the IPv6 address %s, which is not of the public network',
    async (ip) => {
      await expect(assertPublicUrl(`http://[${ip}]/`)).rejects.toMatchObject({ reason: 'private_ip' });
      await expect(assertPublicUrl('https://example.com/', fakeResolver([], [ip]))).rejects.toMatchObject({ reason: 'resolved_to_private' });
    },
  );

  // F-dom-2 HIGH: CGN range (100.64.0.0/10)
  it('F-dom-2: rejects CGN RFC 6598 (100.64-127.x.x)', async () => {
    await expect(assertPublicUrl('http://100.64.0.1/')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
    await expect(assertPublicUrl('http://100.127.255.255/')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
  });

  it('F-dom-2: rejects 198.18/15 RFC 2544 benchmark', async () => {
    await expect(assertPublicUrl('http://198.18.0.1/')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
  });

  it('F-dom-2: rejects 192.0.0/24 IETF protocol assignments', async () => {
    await expect(assertPublicUrl('http://192.0.0.1/')).rejects.toBeInstanceOf(
      UrlSafetyError,
    );
  });
});

describe('assertPublicUrlPinned (T1.8 — DNS pinning)', () => {
  it('rejects a hostname resolving to a private IP', async () => {
    const resolver = fakeResolver(['10.0.0.1']);
    await expect(
      assertPublicUrlPinned('https://evil.example.com/', resolver),
    ).rejects.toBeInstanceOf(UrlSafetyError);
  });

  it('returns pinnedIp for a hostname resolving to a public IP', async () => {
    const resolver = fakeResolver(['93.184.216.34']);
    const result = await assertPublicUrlPinned('https://example.com/', resolver);
    expect(result.url.hostname).toBe('example.com');
    expect(result.pinnedIp).toBe('93.184.216.34');
  });

  it('returns pinnedIp undefined for an IP-literal URL', async () => {
    const result = await assertPublicUrlPinned('https://93.184.216.34/');
    expect(result.pinnedIp).toBeUndefined();
  });

  it('rejects dns_no_records when resolver returns empty', async () => {
    const resolver = fakeResolver([]);
    await expect(
      assertPublicUrlPinned('https://no-records.example.com/', resolver),
    ).rejects.toBeInstanceOf(UrlSafetyError);
  });
});

// The guard refuses loopback, where the servers of these tests listen.
const guard = vi.hoisted(() => ({ localIsPublic: false }));
vi.mock('../connectors/ssrf-guard.js', async (original) => {
  const real = await original<{ isPublicIp: (ip: string) => boolean }>();
  return { ...real, isPublicIp: (ip: string) => guard.localIsPublic || real.isPublicIp(ip) };
});

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

describe('fetchWithPinnedDns connects to the checked address and keeps the host name', () => {
  beforeEach(() => void (guard.localIsPublic = true));
  afterEach(() => void (guard.localIsPublic = false));

  it('sends the host name to an http server at the pinned address', async () => {
    const server = createHttpServer((req, res) => res.end(`${req.headers.host} ${req.url}`));
    const port = await listen(server);
    try {
      const url = new URL(`http://docs.example.test:${port}/path?q=1`);
      const res = await fetchWithPinnedDns({ url, pinnedIp: '127.0.0.1' });
      expect(res.status).toBe(200);
      expect(await new Response(res.body as ReadableStream).text()).toBe(`docs.example.test:${port} /path?q=1`);
    } finally {
      server.close();
    }
  });

  it('asks a TLS server for the host name, not for the address (#382)', async () => {
    const asked: string[] = [];
    // The server has no certificate, so the handshake fails after it reads the name.
    const server = createHttpsServer({
      SNICallback: (name, done) => {
        asked.push(name);
        done(new Error('no certificate'));
      },
    });
    const port = await listen(server);
    try {
      const url = new URL(`https://docs.example.test:${port}/`);
      await expect(fetchWithPinnedDns({ url, pinnedIp: '127.0.0.1' })).rejects.toThrow();
      expect(asked).toEqual(['docs.example.test']);
    } finally {
      server.close();
    }
  });

  it('reaches an address given as a literal', async () => {
    const server = createHttpServer((_req, res) => res.end('ok'));
    const port = await listen(server);
    try {
      const res = await fetchWithPinnedDns({ url: new URL(`http://127.0.0.1:${port}/`), pinnedIp: undefined });
      expect(res.status).toBe(200);
    } finally {
      server.close();
    }
  });
});

// Security audit finding #1 (CWE-918 / OWASP A10): the pinned fetch followed
// 3xx redirects with native fetch's default redirect:'follow', so an
// attacker-controlled public host could 302 to an internal target and bypass
// the SSRF guard. These tests pin the manual-redirect + re-validation contract.
describe('fetchWithPinnedDns — SSRF redirect guard (audit #1)', () => {
  const publicResolver: DnsResolver = {
    resolve4: async () => ['93.184.216.34'],
    resolve6: async () => [],
  };

  it('rejects a redirect whose Location host resolves to a private IP', async () => {
    const send: PinnedRequest = async () =>
      new Response(null, { status: 302, headers: { location: 'http://internal.attacker.test/' } });
    const privateResolver: DnsResolver = {
      resolve4: async () => ['169.254.169.254'],
      resolve6: async () => [],
    };
    const pinned: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: '93.184.216.34' };
    const promise = fetchWithPinnedDns(pinned, privateResolver, send);
    await expect(promise).rejects.toBeInstanceOf(UrlSafetyError);
    await expect(promise).rejects.toMatchObject({ reason: 'resolved_to_private' });
  });

  it('rejects a redirect to a private IP literal (169.254.169.254 metadata)', async () => {
    const send: PinnedRequest = async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      });
    const pinned: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: '93.184.216.34' };
    await expect(
      fetchWithPinnedDns(pinned, publicResolver, send),
    ).rejects.toMatchObject({ reason: 'private_ip' });
  });

  it('follows one public→public redirect and returns the final response', async () => {
    let calls = 0;
    const send: PinnedRequest = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/final' } });
      }
      return new Response('final', { status: 200 });
    };
    const pinned: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: '93.184.216.34' };
    const res = await fetchWithPinnedDns(pinned, publicResolver, send);
    expect(res.status).toBe(200);
    expect(await new Response(res.body as ReadableStream).text()).toBe('final');
  });

  it('rejects a RELATIVE Location that resolves to a private IP literal', async () => {
    // The Location is resolved against the current (original-hostname) URL; a
    // relative redirect must still be re-validated. Here the host is private.
    const send: PinnedRequest = async () =>
      new Response(null, { status: 307, headers: { location: '//169.254.169.254/meta' } });
    const pinned: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: '93.184.216.34' };
    await expect(
      fetchWithPinnedDns(pinned, publicResolver, send),
    ).rejects.toMatchObject({ reason: 'private_ip' });
  });

  it('rejects after exceeding the redirect hop limit', async () => {
    const send: PinnedRequest = async () =>
      new Response(null, { status: 302, headers: { location: 'https://loop.example.com/next' } });
    const pinned: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: '93.184.216.34' };
    await expect(
      fetchWithPinnedDns(pinned, publicResolver, send),
    ).rejects.toMatchObject({ reason: 'too_many_redirects' });
  });

  it('returns a 3xx without a Location header unchanged', async () => {
    const send: PinnedRequest = async () => new Response(null, { status: 304 });
    const pinned: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: '93.184.216.34' };
    const res = await fetchWithPinnedDns(pinned, publicResolver, send);
    expect(res.status).toBe(304);
  });
});
