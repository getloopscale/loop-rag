/**
 * M16 — the SSRF guard (the load-bearing security boundary of the web crawler).
 *
 * A tenant supplies a seed URL; the worker fetches it. Validating the hostname is
 * NOT enough (OWASP SSRF cheat sheet) — the guard resolves the host to its IP(s)
 * and rejects if ANY resolved address is not a globally-routable public unicast IP
 * (blocks loopback, RFC-1918 private, link-local incl. the cloud metadata endpoint
 * 169.254.169.254, CGNAT, IPv6 ULA/link-local, and IPv4-mapped IPv6). Non-http(s)
 * schemes are rejected before DNS. The IP range math is delegated to `ipaddr.js`
 * (Rule 9 — battle-tested; do NOT hand-roll range classification); this module owns
 * only the ~orchestration (parse → resolve → validate every answer). The production
 * fetcher additionally PINS the validated IP (undici Agent) to close the DNS-rebind
 * TOCTOU gap and re-runs this guard on every redirect hop.
 *
 * @see .claude/knowledge-base/discoveries/blueprints/web-crawler-connector-blueprint.md § 6
 */
import { lookup as dnsLookup } from 'node:dns';

import ipaddr from 'ipaddr.js';

/** Raised when a URL targets a non-public IP or a non-http(s) scheme. Typed, fail-fast. */
export class SsrfBlockedError extends Error {
  readonly url: string;
  constructor(message: string, url: string) {
    super(message);
    this.name = 'SsrfBlockedError';
    this.url = url;
  }
}

/** Resolve a host to its addresses (injected for hermetic tests; default = `dns.lookup`). */
export type HostResolver = (host: string) => Promise<{ address: string; family?: number }[]>;

export const defaultResolve: HostResolver = (host) =>
  new Promise((resolve, reject) => {
    dnsLookup(host, { all: true }, (err, addresses) => {
      if (err) reject(err);
      else resolve(addresses.map((a) => ({ address: a.address, family: a.family })));
    });
  });

/**
 * True only when `addr` is a globally-routable public unicast IP. Everything else
 * (loopback/private/link-local/ULA/CGNAT/reserved/multicast/unparseable) is denied.
 * IPv4-mapped IPv6 (`::ffff:a.b.c.d`) is un-mapped and re-checked against IPv4.
 */
export function isPublicIp(addr: string): boolean {
  let ip: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    ip = ipaddr.parse(addr);
  } catch {
    return false; // unparseable → deny
  }
  if (ip.kind() === 'ipv6') {
    const v6 = ip as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) {
      return v6.toIPv4Address().range() === 'unicast';
    }
  }
  return ip.range() === 'unicast';
}

/** Only `http:` and `https:` may be fetched (blocks `file:`/`gopher:`/`data:`/…). */
const ALLOWED_SCHEMES = new Set(['http:', 'https:']);

/**
 * Throw `SsrfBlockedError` unless `rawUrl` is an http(s) URL whose host resolves
 * EXCLUSIVELY to public unicast IPs. Any private/loopback/metadata answer — even
 * one among several — blocks the URL (defends against mixed-record DNS rebinding).
 */
export async function assertPublicUrl(
  rawUrl: string,
  deps: { resolve?: HostResolver } = {},
): Promise<void> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(`malformed URL: ${rawUrl}`, rawUrl);
  }
  if (!ALLOWED_SCHEMES.has(url.protocol)) {
    throw new SsrfBlockedError(`scheme not allowed: ${url.protocol}`, rawUrl);
  }
  const resolve = deps.resolve ?? defaultResolve;
  const answers = await resolve(url.hostname);
  if (answers.length === 0) {
    throw new SsrfBlockedError(`host does not resolve: ${url.hostname}`, rawUrl);
  }
  for (const { address } of answers) {
    if (!isPublicIp(address)) {
      throw new SsrfBlockedError(`host resolves to a non-public IP (${address}): ${url.hostname}`, rawUrl);
    }
  }
}
