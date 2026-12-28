/**
 * Unit tests for ApiKeyAuthVerifier + hashApiKey (r4-api-workspace-isolation P2).
 * The lookup is injected so no Postgres is required.
 */
import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import type { ApiKeyLookup, ApiKeyRecord } from './api-key-verifier.js';
import { ApiKeyAuthVerifier, hashApiKey } from './api-key-verifier.js';

const VALID_KEY = 'sk_test_abcdef0123456789';
const VALID_HASH = createHash('sha256').update(VALID_KEY, 'utf8').digest('hex');

function lookupReturning(record: ApiKeyRecord | null): ApiKeyLookup {
  return (keyHash: string) =>
    Promise.resolve(keyHash === VALID_HASH ? record : null);
}

describe('hashApiKey', () => {
  it('produces the SHA-256 hex of the raw key (matches api_keys.key_hash)', () => {
    expect(hashApiKey(VALID_KEY)).toBe(VALID_HASH);
    expect(hashApiKey(VALID_KEY)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('ApiKeyAuthVerifier.resolvePrincipal', () => {
  it('resolves a Principal with the row workspace_id for a valid, non-revoked key', async () => {
    const v = new ApiKeyAuthVerifier(
      lookupReturning({ id: 'k1', workspaceId: 'ws_acme', userId: 'u1', role: 'admin', scopes: ['rag:read'], revoked: false }),
    );
    await expect(v.resolvePrincipal(VALID_KEY)).resolves.toEqual({ workspaceId: 'ws_acme', userId: 'u1', role: 'admin', scopes: ['rag:read'], keyId: 'k1' });
  });

  it('passes the record scopes through to the Principal (M10)', async () => {
    const v = new ApiKeyAuthVerifier(
      lookupReturning({ id: 'k1', workspaceId: 'ws_acme', userId: 'u1', role: 'member', scopes: ['rag:read', 'rag:write'], revoked: false }),
    );
    const p = await v.resolvePrincipal(VALID_KEY);
    expect(p?.scopes).toEqual(['rag:read', 'rag:write']);
  });

  it('returns null for a revoked key (revoked_at set)', async () => {
    const v = new ApiKeyAuthVerifier(
      lookupReturning({ id: 'k1', workspaceId: 'ws_acme', userId: 'u1', role: 'admin', scopes: ['rag:read'], revoked: true }),
    );
    await expect(v.resolvePrincipal(VALID_KEY)).resolves.toBeNull();
  });

  it('returns null for an unknown key (no matching hash)', async () => {
    const v = new ApiKeyAuthVerifier(lookupReturning({ id: 'k1', workspaceId: 'ws_acme', userId: 'u1', role: 'admin', scopes: ['rag:read'], revoked: false }));
    await expect(v.resolvePrincipal('sk_unknown')).resolves.toBeNull();
  });

  it('returns null for an empty token without hitting the lookup', async () => {
    const lookup = vi.fn<ApiKeyLookup>().mockResolvedValue(null);
    const v = new ApiKeyAuthVerifier(lookup);
    await expect(v.resolvePrincipal('')).resolves.toBeNull();
    expect(lookup).not.toHaveBeenCalled();
  });

  it('fires the touch callback (last_used_at) on success, but not on failure', async () => {
    const touch = vi.fn();
    const v = new ApiKeyAuthVerifier(
      lookupReturning({ id: 'k1', workspaceId: 'ws_acme', userId: 'u1', role: 'admin', scopes: ['rag:read'], revoked: false }),
      touch,
    );
    await v.resolvePrincipal(VALID_KEY);
    expect(touch).toHaveBeenCalledWith('k1');

    touch.mockClear();
    await v.resolvePrincipal('sk_unknown');
    expect(touch).not.toHaveBeenCalled();
  });

  it('verify() mirrors resolvePrincipal !== null', async () => {
    const v = new ApiKeyAuthVerifier(lookupReturning({ id: 'k1', workspaceId: 'ws', userId: 'u1', role: 'admin', scopes: ['rag:read'], revoked: false }));
    await expect(v.verify(VALID_KEY)).resolves.toBe(true);
    await expect(v.verify('nope')).resolves.toBe(false);
  });
});
