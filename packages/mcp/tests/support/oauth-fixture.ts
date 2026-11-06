/**
 * A local authorization server for tests: an RSA key pair generated in-process and a
 * JWKS served over a loopback HTTP listener, so token validation is exercised end to
 * end — fetch, cache, kid lookup, signature — without any network beyond 127.0.0.1.
 *
 * The issuer is the listener's own origin with a trailing slash, which is the shape
 * Hydra uses and the one the default JWKS derivation (`<issuer>.well-known/jwks.json`)
 * has to handle.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWTPayload } from 'jose';

export const TEST_RESOURCE = 'https://app-dev.example.test/mcp/rag';
export const TEST_KID = 'test-key-1';

export interface SignOptions {
  /** Overrides the protected header's kid; `null` omits it. */
  readonly kid?: string | null;
  readonly typ?: string;
  /** Seconds from now; negative for an already-expired token. Default 300. */
  readonly expiresIn?: number;
  /** Signs with a key the JWKS does not publish (same kid unless overridden). */
  readonly foreignKey?: boolean;
}

export interface OAuthFixture {
  readonly issuer: string;
  readonly jwksUri: string;
  /** Number of JWKS fetches served so far. */
  jwksRequests(): number;
  /** A valid access token for TEST_RESOURCE, with `claims` merged over the defaults. */
  sign(claims?: Record<string, unknown>, opts?: SignOptions): Promise<string>;
  /** An HS256 token whose secret is the public modulus text — the classic key-confusion shape. */
  signHs256(claims?: Record<string, unknown>): Promise<string>;
  /** An unsecured `alg: none` token. */
  signNone(claims?: Record<string, unknown>): string;
  close(): Promise<void>;
}

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export async function startOAuthFixture(): Promise<OAuthFixture> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const foreign = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: TEST_KID, alg: 'RS256', use: 'sig' };

  let requests = 0;
  const server: Server = createServer((req, res) => {
    if (req.url === '/.well-known/jwks.json') {
      requests += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const issuer = `http://127.0.0.1:${port}/`;

  const defaults = (): JWTPayload => ({
    iss: issuer,
    aud: [TEST_RESOURCE],
    sub: 'user-1',
    tenant_id: 'tenant-a',
    iat: nowSeconds(),
  });

  const sign = async (claims: Record<string, unknown> = {}, opts: SignOptions = {}): Promise<string> => {
    const key: CryptoKey = opts.foreignKey === true ? foreign.privateKey : privateKey;
    const header: { alg: string; kid?: string; typ?: string } = { alg: 'RS256' };
    if (opts.kid !== null) header.kid = opts.kid ?? TEST_KID;
    if (opts.typ !== undefined) header.typ = opts.typ;
    const payload = { ...defaults(), exp: nowSeconds() + (opts.expiresIn ?? 300), ...claims };
    return new SignJWT(payload).setProtectedHeader(header).sign(key);
  };

  return {
    issuer,
    jwksUri: `${issuer}.well-known/jwks.json`,
    jwksRequests: () => requests,
    sign,
    signHs256: async (claims = {}) =>
      new SignJWT({ ...defaults(), exp: nowSeconds() + 300, ...claims })
        .setProtectedHeader({ alg: 'HS256', kid: TEST_KID })
        .sign(new TextEncoder().encode(String(jwk.n))),
    signNone: (claims = {}) =>
      `${base64url({ alg: 'none', kid: TEST_KID })}.${base64url({ ...defaults(), exp: nowSeconds() + 300, ...claims })}.`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
