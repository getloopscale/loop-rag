/**
 * M16 — SSRF guard unit tests (the load-bearing security proof).
 * Proves assertPublicUrl throws SsrfBlockedError for loopback / private / link-local
 * (metadata) / IPv4-mapped IPv6 / non-http(s) scheme / any-private-in-a-multi-record
 * set, and allows a genuinely public IP. All via an injected fake resolver — no DNS.
 */
import { describe, expect, it, vi } from 'vitest';

import { assertPublicUrl, isPublicIp, SsrfBlockedError } from './ssrf-guard.js';

/** A fake resolver returning the given addresses for any host. */
function fakeResolve(addresses: string[]): (host: string) => Promise<{ address: string }[]> {
  return vi.fn(async () => addresses.map((address) => ({ address })));
}

describe('isPublicIp', () => {
  it('classifies public vs non-public correctly', () => {
    expect(isPublicIp('8.8.8.8')).toBe(true);
    expect(isPublicIp('1.1.1.1')).toBe(true);
    expect(isPublicIp('127.0.0.1')).toBe(false); // loopback
    expect(isPublicIp('10.0.0.1')).toBe(false); // private
    expect(isPublicIp('192.168.1.1')).toBe(false); // private
    expect(isPublicIp('172.16.0.1')).toBe(false); // private
    expect(isPublicIp('169.254.169.254')).toBe(false); // link-local metadata
    expect(isPublicIp('100.64.0.1')).toBe(false); // CGNAT
    expect(isPublicIp('::1')).toBe(false); // ipv6 loopback
    expect(isPublicIp('fc00::1')).toBe(false); // ipv6 ULA
    expect(isPublicIp('fe80::1')).toBe(false); // ipv6 link-local
    expect(isPublicIp('::ffff:127.0.0.1')).toBe(false); // IPv4-mapped loopback (un-mapped + re-checked)
    expect(isPublicIp('::ffff:8.8.8.8')).toBe(true); // IPv4-mapped public
    expect(isPublicIp('2606:4700:4700::1111')).toBe(true); // native public IPv6
    expect(isPublicIp('0.0.0.0')).toBe(false); // unspecified
    expect(isPublicIp('255.255.255.255')).toBe(false); // broadcast
    expect(isPublicIp('224.0.0.1')).toBe(false); // multicast
    expect(isPublicIp('not-an-ip')).toBe(false); // unparseable → deny
  });
});

describe('assertPublicUrl', () => {
  it('test_ssrf_blocks_loopback', async () => {
    await expect(assertPublicUrl('http://evil.test/', { resolve: fakeResolve(['127.0.0.1']) }))
      .rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('test_ssrf_blocks_private', async () => {
    for (const ip of ['10.0.0.1', '192.168.1.1', '172.16.0.1']) {
      await expect(assertPublicUrl('http://internal.test/', { resolve: fakeResolve([ip]) }))
        .rejects.toBeInstanceOf(SsrfBlockedError);
    }
  });

  it('test_ssrf_blocks_link_local_metadata', async () => {
    await expect(assertPublicUrl('http://metadata.test/', { resolve: fakeResolve(['169.254.169.254']) }))
      .rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('test_ssrf_blocks_ipv4_mapped_ipv6', async () => {
    await expect(assertPublicUrl('http://mapped.test/', { resolve: fakeResolve(['::ffff:127.0.0.1']) }))
      .rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('test_ssrf_blocks_non_http_scheme', async () => {
    // rejected BEFORE any DNS resolution (a resolver that would pass is never consulted).
    const resolve = fakeResolve(['8.8.8.8']);
    await expect(assertPublicUrl('file:///etc/passwd', { resolve })).rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicUrl('gopher://x/', { resolve })).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('test_ssrf_blocks_when_ANY_resolved_ip_private', async () => {
    // a multi-record host where one answer is public and one is private → BLOCKED
    // (prevents a DNS-rebind where the attacker mixes a public + a private record).
    await expect(assertPublicUrl('http://mixed.test/', { resolve: fakeResolve(['8.8.8.8', '10.0.0.1']) }))
      .rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('test_ssrf_blocks_when_host_does_not_resolve', async () => {
    await expect(assertPublicUrl('http://nxdomain.test/', { resolve: fakeResolve([]) }))
      .rejects.toBeInstanceOf(SsrfBlockedError);
  });

  it('test_ssrf_blocks_malformed_url', async () => {
    await expect(assertPublicUrl('ht tp://[', { resolve: fakeResolve(['8.8.8.8']) }))
      .rejects.toThrow(/malformed URL/);
  });

  it('the SsrfBlockedError message distinguishes the block reason + carries the url', async () => {
    await expect(assertPublicUrl('file:///x', { resolve: fakeResolve(['8.8.8.8']) })).rejects.toThrow(/scheme not allowed/);
    await expect(assertPublicUrl('http://h/', { resolve: fakeResolve(['10.0.0.1']) })).rejects.toThrow(/non-public IP/);
    await expect(assertPublicUrl('http://h/', { resolve: fakeResolve([]) })).rejects.toThrow(/does not resolve/);
    await assertPublicUrl('http://h/', { resolve: fakeResolve(['10.0.0.1']) }).catch((e: SsrfBlockedError) => {
      expect(e.url).toBe('http://h/');
    });
  });

  it('test_ssrf_allows_public', async () => {
    await expect(assertPublicUrl('https://example.com/page', { resolve: fakeResolve(['93.184.216.34']) }))
      .resolves.toBeUndefined();
  });
});
