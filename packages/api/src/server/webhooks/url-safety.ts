/**
 * SSRF guard for POST /v1/documents/url per EC-1 absorbed (OWASP A10).
 *
 * @see EC-1 (SSRF risk on unvalidated fetch(body.url))
 * @see OWASP A10 (Server-Side Request Forgery)
 */
import { resolve4, resolve6 } from 'node:dns/promises';
import { isIP } from 'node:net';

import { createUndiciRawFetch } from '../connectors/pinned-raw-fetch.js';

// ---------- DnsResolver ----------

export interface DnsResolver {
  resolve4(host: string): Promise<string[]>;
  resolve6(host: string): Promise<string[]>;
}

const DEFAULT_RESOLVER: DnsResolver = { resolve4, resolve6 };
const ALLOWED_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:']);

// ---------- private IP range helpers ----------

/**
 * IPv4 private/reserved range checkers keyed by first octet.
 * Lookup table eliminates the if-chain (CC=22 → CC~3).
 */
const IPV4_PRIVATE_CHECKS: ReadonlyMap<number, (b: number) => boolean> = new Map<number, (b: number) => boolean>([
  [0, () => true],                                   // 0.0.0.0/8 reserved
  [10, () => true],                                  // 10.0.0.0/8 RFC 1918
  [100, (b: number) => b >= 64 && b <= 127],         // 100.64.0.0/10 CGN RFC 6598
  [127, () => true],                                 // 127.0.0.0/8 loopback
  [169, (b: number) => b === 254],                   // 169.254.0.0/16 link-local
  [172, (b: number) => b >= 16 && b <= 31],          // 172.16.0.0/12 RFC 1918
  [192, (b: number) => b === 168 || b === 0],        // 192.168.0.0/16 + 192.0.0.0/24
  [198, (b: number) => b === 18 || b === 19],        // 198.18.0.0/15 RFC 2544
]);

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a >= 224) return true; // multicast + reserved
  const check = IPV4_PRIVATE_CHECKS.get(a);
  return check !== undefined && check(b);
}

/** IPv6 private/reserved ranges (loopback, mapped-v4, NAT64, 6to4, ULA, multicast, link-local). */
function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::1') return true;
  if (lower.startsWith('::ffff:')) return true;
  if (lower.startsWith('64:ff9b:')) return true;
  if (/^2002:/.test(lower)) return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (lower.startsWith('ff')) return true;
  if (/^fe[89ab]/.test(lower)) return true;
  return false;
}

function isPrivateIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) return isPrivateIpv6(ip);
  return false;
}

// ---------- URL validation helpers ----------

/** Parse + validate URL scheme; throw UrlSafetyError on failure. */
function parseAndValidateUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UrlSafetyError('invalid_url', rawUrl);
  }
  if (!ALLOWED_SCHEMES.has(url.protocol)) {
    throw new UrlSafetyError('scheme_not_allowed', url.protocol);
  }
  return url;
}

/** Resolve hostname to IPs; throw UrlSafetyError if all private or no records. */
async function resolveAndAssertPublic(
  host: string,
  resolver: DnsResolver,
): Promise<string[]> {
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
  return allIps;
}

// ---------- public API ----------

export async function assertPublicUrl(
  rawUrl: string,
  resolver: DnsResolver = DEFAULT_RESOLVER,
): Promise<URL> {
  const url = parseAndValidateUrl(rawUrl);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) !== 0) {
    if (isPrivateIp(host)) throw new UrlSafetyError('private_ip', host);
    return url;
  }
  await resolveAndAssertPublic(host, resolver);
  return url;
}

/** Result of `assertPublicUrlPinned` — URL + resolved IP for TOCTOU-safe fetch. */
export interface PinnedUrl {
  readonly url: URL;
  readonly pinnedIp: string | undefined;
}

export async function assertPublicUrlPinned(
  rawUrl: string,
  resolver: DnsResolver = DEFAULT_RESOLVER,
): Promise<PinnedUrl> {
  const url = parseAndValidateUrl(rawUrl);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) !== 0) {
    if (isPrivateIp(host)) throw new UrlSafetyError('private_ip', host);
    return { url, pinnedIp: undefined };
  }
  const allIps = await resolveAndAssertPublic(host, resolver);
  return { url, pinnedIp: allIps[0] };
}

/**
 * Max redirect hops followed by `fetchWithPinnedDns`. Ingest never needs deep
 * redirect chains; bounding the loop prevents redirect-loop DoS.
 */
const MAX_REDIRECTS = 5;

/** Large documents on slow servers need longer than a page of the web crawler. */
const REQUEST_TIMEOUT_MS = 60_000;

/** Statuses that a `Response` accepts only without a body. */
const NO_BODY: ReadonlySet<number> = new Set([204, 205, 304]);

/** One request to the address that was checked. It does not follow a redirect. */
export type PinnedRequest = (pinned: PinnedUrl) => Promise<Response>;

/**
 * The URL keeps its host, and only the connection goes to the pinned address. TLS asks for the
 * host name and checks the certificate against it, so the address cannot take its place in the URL.
 */
const pinnedRequest: PinnedRequest = async ({ url, pinnedIp }) => {
  const request = createUndiciRawFetch({
    timeoutMs: REQUEST_TIMEOUT_MS,
    ...(pinnedIp !== undefined ? { resolve: () => Promise.resolve([{ address: pinnedIp }]) } : {}),
  });
  const { status, headers, body } = await request(url.toString());
  const kept = ['content-length', 'content-type', 'location'].flatMap((name): [string, string][] => {
    const value = headers.get(name);
    return value === null ? [] : [[name, value]];
  });
  return new Response(NO_BODY.has(status) ? null : (body as ReadableStream<Uint8Array> | null), { status, headers: kept });
};

/**
 * Fetch a URL using a pre-resolved IP to prevent DNS rebinding.
 *
 * Security audit finding #1 (CWE-918 / OWASP A10): redirects are followed
 * MANUALLY. Each 3xx `Location` is re-validated through `assertPublicUrlPinned`
 * before the next hop, so an attacker-controlled public host cannot 302 to an
 * internal target (e.g. `169.254.169.254`) and bypass the SSRF guard — the same
 * mitigation the webhook sender applies via `redirect:'manual'`. Bounded to
 * `MAX_REDIRECTS` hops; a 3xx without a `Location` is returned unchanged.
 */
export async function fetchWithPinnedDns(
  pinned: PinnedUrl,
  resolver: DnsResolver = DEFAULT_RESOLVER,
  send: PinnedRequest = pinnedRequest,
): Promise<Response> {
  let current = pinned;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const res = await send(current);
    if (res.status < 300 || res.status >= 400) return res;
    const location = res.headers.get('location');
    if (location === null || location === '') return res;
    await res.body?.cancel();
    // Re-validate the redirect target — throws UrlSafetyError when private.
    const nextUrl = new URL(location, current.url);
    current = await assertPublicUrlPinned(nextUrl.toString(), resolver);
  }
  throw new UrlSafetyError('too_many_redirects', `exceeded ${MAX_REDIRECTS} redirects`);
}

// ---------- UrlSafetyError (placed last to avoid lizard TS parser scope leak) ----------

export class UrlSafetyError extends Error {
  readonly reason: string;
  readonly detail: string | undefined;
  constructor(reason: string, detail?: string) {
    super(`URL is unsafe: ${reason}${detail !== undefined ? ` (${detail})` : ''}`);
    Object.setPrototypeOf(this, UrlSafetyError.prototype);
    this.name = 'UrlSafetyError';
    this.reason = reason;
    this.detail = detail;
  }
}
