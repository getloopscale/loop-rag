/**
 * Unit tests for assertPublicUrl SSRF guard (T2.5 / EC-1 absorbed). Plan
 * declares 8 tests; this file ships all 8 verbatim per plan TDD section.
 *
 * @see EC-1 (SSRF risk on unvalidated fetch(body.url))
 * @see OWASP A10 (Server-Side Request Forgery)
 */
import { describe, expect, it } from 'vitest';

import { assertPublicUrl, UrlSafetyError } from './url-safety.js';
import type { DnsResolver } from './url-safety.js';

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
