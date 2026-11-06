import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startOAuthFixture, TEST_RESOURCE, type OAuthFixture } from '../../tests/support/oauth-fixture.js';

import { createTokenVerifier, InvalidTokenError, TokenVerifierUnavailableError, type TokenVerifier } from './token-verifier.js';

let as: OAuthFixture;
let verifier: TokenVerifier;

beforeAll(async () => {
  as = await startOAuthFixture();
  verifier = createTokenVerifier({ issuer: as.issuer, resource: TEST_RESOURCE, jwksUri: as.jwksUri });
});

afterAll(async () => {
  await as.close();
});

async function rejection(token: string): Promise<InvalidTokenError> {
  const err = await verifier.verify(token).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(InvalidTokenError);
  return err as InvalidTokenError;
}

describe('createTokenVerifier — accepted tokens', () => {
  it('returns the tenant, subject, account and scopes of a valid token', async () => {
    const token = await as.sign({ account_id: 'acct-1', scope: 'rag:read rag:write' });
    await expect(verifier.verify(token)).resolves.toEqual({
      tenantId: 'tenant-a',
      subject: 'user-1',
      accountId: 'acct-1',
      scopes: ['rag:read', 'rag:write'],
    });
  });

  it('accepts a string audience equal to the resource', async () => {
    const id = await verifier.verify(await as.sign({ aud: TEST_RESOURCE }));
    expect(id.tenantId).toBe('tenant-a');
  });

  it('reads scopes from an scp array when scope is absent', async () => {
    const id = await verifier.verify(await as.sign({ scp: ['rag:read'] }));
    expect(id.scopes).toEqual(['rag:read']);
  });

  it('accepts typ at+jwt', async () => {
    await expect(verifier.verify(await as.sign({}, { typ: 'at+jwt' }))).resolves.toBeDefined();
  });

  it('accepts a token that expired within the 60s leeway', async () => {
    await expect(verifier.verify(await as.sign({}, { expiresIn: -30 }))).resolves.toBeDefined();
  });

  it('omits accountId when the token carries none', async () => {
    const id = await verifier.verify(await as.sign());
    expect(id).not.toHaveProperty('accountId');
  });
});

describe('createTokenVerifier — rejected tokens', () => {
  it('rejects a token from another issuer', async () => {
    expect((await rejection(await as.sign({ iss: 'https://evil.example/' }))).reason).toMatch(/iss/);
  });

  it('rejects a token whose audience does not contain the resource', async () => {
    expect((await rejection(await as.sign({ aud: ['https://app-dev.example.test/mcp/memory'] }))).reason).toMatch(/aud/);
  });

  it('rejects an expired token past the leeway', async () => {
    expect((await rejection(await as.sign({}, { expiresIn: -120 }))).reason).toMatch(/exp/);
  });

  it('rejects a token whose nbf is in the future past the leeway', async () => {
    await rejection(await as.sign({ nbf: Math.floor(Date.now() / 1000) + 600 }));
  });

  it('rejects an HS256 token', async () => {
    expect((await rejection(await as.signHs256())).reason).toMatch(/alg/);
  });

  it('rejects an alg=none token', async () => {
    expect((await rejection(as.signNone())).reason).toMatch(/alg/);
  });

  it('rejects a token signed with a key the JWKS does not publish (unknown kid)', async () => {
    await rejection(await as.sign({}, { kid: 'rotated-away', foreignKey: true }));
  });

  it('rejects a token whose signature does not match the published key', async () => {
    await rejection(await as.sign({}, { foreignKey: true }));
  });

  it('rejects a token with no kid', async () => {
    expect((await rejection(await as.sign({}, { kid: null }))).reason).toMatch(/kid/);
  });

  it('rejects a token with an unexpected typ', async () => {
    expect((await rejection(await as.sign({}, { typ: 'id_token+jwt' }))).reason).toMatch(/typ/);
  });

  it('rejects a token without tenant_id', async () => {
    expect((await rejection(await as.sign({ tenant_id: undefined }))).reason).toMatch(/tenant_id/);
  });

  it('rejects a token with an empty tenant_id', async () => {
    expect((await rejection(await as.sign({ tenant_id: '' }))).reason).toMatch(/tenant_id/);
  });

  it('rejects a tenant_id that is not a workspace identifier', async () => {
    expect((await rejection(await as.sign({ tenant_id: 'a/../b' }))).reason).toMatch(/tenant_id/);
  });

  it('rejects a token without sub', async () => {
    expect((await rejection(await as.sign({ sub: undefined }))).reason).toMatch(/sub/);
  });

  it('rejects something that is not a JWT', async () => {
    await rejection('rag_live_not_a_jwt');
  });

  it('never carries the token in the error message', async () => {
    const token = await as.sign({ iss: 'https://evil.example/' });
    const err = await rejection(token);
    expect(err.message).not.toContain(token);
  });
});

describe('createTokenVerifier — JWKS availability', () => {
  it('fails closed with a distinct error when the JWKS cannot be fetched', async () => {
    const offline = createTokenVerifier({ issuer: as.issuer, resource: TEST_RESOURCE, jwksUri: 'http://127.0.0.1:1/jwks.json' });
    const err = await offline.verify(await as.sign()).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(TokenVerifierUnavailableError);
  });

  it('caches the key set instead of fetching it per token', async () => {
    const fresh = createTokenVerifier({ issuer: as.issuer, resource: TEST_RESOURCE, jwksUri: as.jwksUri });
    const before = as.jwksRequests();
    await fresh.verify(await as.sign());
    await fresh.verify(await as.sign());
    await fresh.verify(await as.sign());
    expect(as.jwksRequests() - before).toBe(1);
  });
});
