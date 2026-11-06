/**
 * A local authorization server for the MCP host tests: an in-process RSA key and a
 * JWKS served on a loopback listener, so the host validates real RS256 tokens end to
 * end. The token-validation rules themselves are tested in `@usetheo/rag-mcp`; this
 * fixture only mints the valid tokens the tenancy tests need.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export const TEST_RESOURCE = 'https://app-dev.example.test/mcp/rag';
const KID = 'host-test-key';

export interface OAuthFixture {
  readonly issuer: string;
  readonly jwksUri: string;
  /** A valid access token for TEST_RESOURCE issued to `tenantId`. */
  tokenFor(tenantId: string, subject?: string): Promise<string>;
  close(): Promise<void>;
}

export async function startOAuthFixture(): Promise<OAuthFixture> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: KID, alg: 'RS256', use: 'sig' };
  const server: Server = createServer((req, res) => {
    if (req.url === '/.well-known/jwks.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return {
    issuer,
    jwksUri: `${issuer}.well-known/jwks.json`,
    tokenFor: (tenantId, subject = `user-of-${tenantId}`) =>
      new SignJWT({ tenant_id: tenantId })
        .setProtectedHeader({ alg: 'RS256', kid: KID, typ: 'at+jwt' })
        .setIssuer(issuer)
        .setAudience(TEST_RESOURCE)
        .setSubject(subject)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
