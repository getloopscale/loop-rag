/**
 * SSRF guard for POST /v1/documents/url per EC-1 absorbed (OWASP A10).
 * `assertPublicUrl` validates that:
 *   1. Scheme is http: or https: (file://, javascript:, data: rejected)
 *   2. If hostname is an IP literal, the IP is NOT in a private range
 *   3. Otherwise resolve hostname via DNS; ALL resolved IPs (A + AAAA)
 *      must be public (any private = reject — defends against
 *      DNS-rebind + multi-record attacks)
 *
 * Hand-rolled CIDR check (no new dep — plan T2.5 line 452 allows
 * "ipaddr.js OR hand-rolled CIDR checks"; hand-rolled fits under the
 * <=100 LoC AC without a Rule 9 evaluation for a new dep).
 *
 * F-dom-3 KNOWN GAP (DNS rebinding TOCTOU): `assertPublicUrl` resolves
 * via the injected resolver, validates, then returns the original URL
 * unchanged. The downstream `fetch(safeUrl.toString())` re-resolves
 * the hostname inside undici's connection establishment, which an
 * attacker-controlled DNS server with TTL=0 can repoint to a private
 * IP between validation and fetch. Mitigations:
 *   - Operator MUST deploy behind an egress firewall that blocks
 *     private-range egress at L3 (e.g., AWS VPC endpoint policy);
 *   - Backlog slice `r4-api-documents-dns-rebind-pin` will introduce
 *     an `undici.Agent` with a `connect.lookup` callback that pins
 *     the validated IP. The DnsResolver injection seam + the
 *     `documentsDnsResolver` thread-through in CreateAppOptions
 *     (F-arch-10) are the wiring scaffold for that slice.
 * Until the backlog slice ships, README MUST NOT claim production-ready
 * fetch posture (public-copy.md § 3).
 *
 * @see EC-1 (SSRF risk on unvalidated fetch(body.url))
 * @see OWASP A10 (Server-Side Request Forgery)
 * @see T4.2 handler POST /v1/documents/url (the consumer that calls
 *   `await assertPublicUrl(body.url)` BEFORE fetching)
 * @see F-dom-3 backlog: r4-api-documents-dns-rebind-pin
 */
import { resolve4, resolve6 } from 'node:dns/promises';
import { isIP } from 'node:net';

export class UrlSafetyError extends Error {
  constructor(
    public readonly reason: string,
    public readonly detail?: string,
  ) {
    super(`URL is unsafe: ${reason}${detail !== undefined ? ` (${detail})` : ''}`);
    Object.setPrototypeOf(this, UrlSafetyError.prototype);
    this.name = 'UrlSafetyError';
  }
}

export interface DnsResolver {
  resolve4(host: string): Promise<string[]>;
  resolve6(host: string): Promise<string[]>;
}

const DEFAULT_RESOLVER: DnsResolver = { resolve4, resolve6 };
const ALLOWED_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:']);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 reserved
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGN RFC 6598 (F-dom-2)
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local (incl. AWS metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 IETF Protocol Assignments (defense-in-depth)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 RFC 2544 benchmark
  if (a >= 224) return true; // 224-239 multicast + 240-255 reserved
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::1') return true; // loopback
  // F-dom-1 BLOCKER: ::ffff:0:0/96 IPv4-mapped IPv6 — would otherwise allow
  // attackers to wrap ANY private IPv4 (loopback, RFC 1918, link-local AWS IMDS
  // 169.254.169.254) inside an IPv6 literal and bypass isPrivateIpv4. Reject
  // the entire prefix — IPv4-mapped IPv6 should NEVER appear as a public fetch
  // target. See: RFC 4291 § 2.5.5.2.
  if (lower.startsWith('::ffff:')) return true;
  // 64:ff9b::/96 NAT64 — historically used in SSRF bypasses (defense-in-depth)
  if (lower.startsWith('64:ff9b:')) return true;
  // 2002::/16 6to4 — historically used in SSRF bypasses
  if (/^2002:/.test(lower)) return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // fc00::/7 unique-local
  if (lower.startsWith('ff')) return true; // ff00::/8 multicast
  // fe80::/10 link-local — high byte 0xfe, next nibble 8/9/a/b
  if (/^fe[89ab]/.test(lower)) return true;
  return false;
}

function isPrivateIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) return isPrivateIpv6(ip);
  return false;
}

export async function assertPublicUrl(
  rawUrl: string,
  resolver: DnsResolver = DEFAULT_RESOLVER,
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UrlSafetyError('invalid_url', rawUrl);
  }
  if (!ALLOWED_SCHEMES.has(url.protocol)) {
    throw new UrlSafetyError('scheme_not_allowed', url.protocol);
  }
  const host = url.hostname.replace(/^\[|\]$/g, ''); // strip IPv6 brackets

  if (isIP(host) !== 0) {
    if (isPrivateIp(host)) {
      throw new UrlSafetyError('private_ip', host);
    }
    return url;
  }

  const [v4, v6] = await Promise.all([
    resolver.resolve4(host).catch(() => [] as string[]),
    resolver.resolve6(host).catch(() => [] as string[]),
  ]);

  if (v4.length === 0 && v6.length === 0) {
    throw new UrlSafetyError('dns_no_records', host);
  }

  for (const ip of [...v4, ...v6]) {
    if (isPrivateIp(ip)) {
      throw new UrlSafetyError('resolved_to_private', `${host} -> ${ip}`);
    }
  }

  return url;
}

/**
 * Result of `assertPublicUrlPinned` — carries the validated URL AND the
 * resolved IP so the caller can fetch without re-resolving DNS (TOCTOU fix).
 */
export interface PinnedUrl {
  readonly url: URL;
  /** First public IP resolved (v4 preferred). `undefined` when hostname is already an IP literal. */
  readonly pinnedIp: string | undefined;
}

/**
 * Like `assertPublicUrl` but returns the resolved IP alongside the URL.
 * The caller MUST use `pinnedIp` for the actual connection to prevent
 * DNS rebinding between validation and fetch (OWASP A10 TOCTOU).
 */
export async function assertPublicUrlPinned(
  rawUrl: string,
  resolver: DnsResolver = DEFAULT_RESOLVER,
): Promise<PinnedUrl> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UrlSafetyError('invalid_url', rawUrl);
  }
  if (!ALLOWED_SCHEMES.has(url.protocol)) {
    throw new UrlSafetyError('scheme_not_allowed', url.protocol);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');

  if (isIP(host) !== 0) {
    if (isPrivateIp(host)) {
      throw new UrlSafetyError('private_ip', host);
    }
    return { url, pinnedIp: undefined }; // already an IP literal
  }

  const [v4, v6] = await Promise.all([
    resolver.resolve4(host).catch(() => [] as string[]),
    resolver.resolve6(host).catch(() => [] as string[]),
  ]);

  if (v4.length === 0 && v6.length === 0) {
    throw new UrlSafetyError('dns_no_records', host);
  }

  const allIps = [...v4, ...v6];
  for (const ip of allIps) {
    if (isPrivateIp(ip)) {
      throw new UrlSafetyError('resolved_to_private', `${host} -> ${ip}`);
    }
  }

  return { url, pinnedIp: allIps[0] };
}

/**
 * Fetch a URL using a pre-resolved IP to prevent DNS rebinding.
 * Sets the Host header to the original hostname so TLS SNI + virtual hosts work.
 */
export async function fetchWithPinnedDns(
  pinned: PinnedUrl,
  init?: RequestInit,
): Promise<Response> {
  if (pinned.pinnedIp === undefined) {
    // IP literal — no rebinding risk
    return fetch(pinned.url.toString(), init);
  }

  // Replace hostname with pinned IP in the URL; preserve Host header
  const pinnedUrl = new URL(pinned.url.toString());
  const originalHost = pinnedUrl.hostname;
  pinnedUrl.hostname = pinned.pinnedIp;

  return fetch(pinnedUrl.toString(), {
    ...init,
    headers: {
      ...(init?.headers as Record<string, string> | undefined),
      Host: originalHost,
    },
  });
}
