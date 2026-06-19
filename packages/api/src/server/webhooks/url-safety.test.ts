/**
 * Unit tests for assertPublicUrl SSRF guard (T2.5 / EC-1 absorbed). Plan
 * declares 8 tests; this file ships all 8 verbatim per plan TDD section.
 *
 * @see EC-1 (SSRF risk on unvalidated fetch(body.url))
 * @see OWASP A10 (Server-Side Request Forgery)
 */
import { describe, expect, it } from 'vitest';

import {
  assertPublicUrl,
  assertPublicUrlPinned,
  fetchWithPinnedDns,
  UrlSafetyError,
} from './url-safety.js';
import type { DnsResolver, PinnedUrl } from './url-safety.js';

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

describe('fetchWithPinnedDns (T1.8 — DNS-pinned fetch)', () => {
  it('replaces hostname with pinnedIp and sets Host header', async () => {
    let capturedUrl = '';
    let capturedHost = '';

    // Mock global fetch to capture the request
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      capturedHost = (init?.headers as Record<string, string>)?.['Host'] ?? '';
      return new Response('ok', { status: 200 });
    };

    try {
      const pinned: PinnedUrl = {
        url: new URL('https://example.com/path'),
        pinnedIp: '93.184.216.34',
      };
      const res = await fetchWithPinnedDns(pinned);
      expect(res.status).toBe(200);
      expect(capturedUrl).toContain('93.184.216.34');
      expect(capturedHost).toBe('example.com');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('uses original URL for IP-literal (pinnedIp undefined)', async () => {
    let capturedUrl = '';
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input: string | URL | Request) => {
      capturedUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return new Response('ok', { status: 200 });
    };

    try {
      const pinned: PinnedUrl = {
        url: new URL('https://93.184.216.34/path'),
        pinnedIp: undefined,
      };
      const res = await fetchWithPinnedDns(pinned);
      expect(res.status).toBe(200);
      expect(capturedUrl).toContain('93.184.216.34');
    } finally {
      globalThis.fetch = originalFetch;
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
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(null, { status: 302, headers: { location: 'http://internal.attacker.test/' } });
    const privateResolver: DnsResolver = {
      resolve4: async () => ['169.254.169.254'],
      resolve6: async () => [],
    };
    try {
      const pinned: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: '93.184.216.34' };
      const promise = fetchWithPinnedDns(pinned, undefined, privateResolver);
      await expect(promise).rejects.toBeInstanceOf(UrlSafetyError);
      await expect(promise).rejects.toMatchObject({ reason: 'resolved_to_private' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects a redirect to a private IP literal (169.254.169.254 metadata)', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      });
    try {
      const pinned: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: '93.184.216.34' };
      await expect(
        fetchWithPinnedDns(pinned, undefined, publicResolver),
      ).rejects.toMatchObject({ reason: 'private_ip' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('follows one public→public redirect and returns the final response', async () => {
    let calls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/final' } });
      }
      return new Response('final', { status: 200 });
    };
    try {
      const pinned: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: '93.184.216.34' };
      const res = await fetchWithPinnedDns(pinned, undefined, publicResolver);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('final');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects a RELATIVE Location that resolves to a private IP literal', async () => {
    // The Location is resolved against the current (original-hostname) URL; a
    // relative redirect must still be re-validated. Here the host is private.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(null, { status: 307, headers: { location: '//169.254.169.254/meta' } });
    try {
      const pinned: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: '93.184.216.34' };
      await expect(
        fetchWithPinnedDns(pinned, undefined, publicResolver),
      ).rejects.toMatchObject({ reason: 'private_ip' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects after exceeding the redirect hop limit', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(null, { status: 302, headers: { location: 'https://loop.example.com/next' } });
    try {
      const pinned: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: '93.184.216.34' };
      await expect(
        fetchWithPinnedDns(pinned, undefined, publicResolver),
      ).rejects.toMatchObject({ reason: 'too_many_redirects' });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('returns a 3xx without a Location header unchanged', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(null, { status: 304 });
    try {
      const pinned: PinnedUrl = { url: new URL('https://example.com/doc'), pinnedIp: '93.184.216.34' };
      const res = await fetchWithPinnedDns(pinned, undefined, publicResolver);
      expect(res.status).toBe(304);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
