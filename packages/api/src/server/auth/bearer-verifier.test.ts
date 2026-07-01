/**
 * R4.1 cross-cutting / r4-api-auth-baseline T1.2 — BearerAuthVerifier unit tests.
 */
import { describe, expect, it } from 'vitest';

import { BearerAuthVerifier, readApiKey } from './bearer-verifier.js';

describe('readApiKey (env reader with fail-closed semantics)', () => {
  it('returns the value when LOOPKNOWLEDGE_API_KEY is set', () => {
    expect(readApiKey({ LOOPKNOWLEDGE_API_KEY: 'secret-123' })).toBe('secret-123');
  });

  it('returns undefined when LOOPKNOWLEDGE_API_KEY is absent → auth disabled', () => {
    expect(readApiKey({})).toBeUndefined();
  });

  it('returns empty string when LOOPKNOWLEDGE_API_KEY is empty → fail-closed sentinel', () => {
    expect(readApiKey({ LOOPKNOWLEDGE_API_KEY: '' })).toBe('');
  });

  it('returns empty string when LOOPKNOWLEDGE_API_KEY is whitespace-only → fail-closed', () => {
    expect(readApiKey({ LOOPKNOWLEDGE_API_KEY: '   ' })).toBe('');
    expect(readApiKey({ LOOPKNOWLEDGE_API_KEY: '\t\n' })).toBe('');
  });

  it('preserves value verbatim — no trim (EC-3 from loopmem)', () => {
    expect(readApiKey({ LOOPKNOWLEDGE_API_KEY: ' padded ' })).toBe(' padded ');
  });
});

describe('BearerAuthVerifier (constant-time compare + EC-4 length guard)', () => {
  it('returns true for matching token', async () => {
    const v = new BearerAuthVerifier('my-key');
    expect(await v.verify('my-key')).toBe(true);
  });

  it('returns false for wrong token', async () => {
    const v = new BearerAuthVerifier('my-key');
    expect(await v.verify('wrong')).toBe(false);
  });

  it('returns false for empty token', async () => {
    const v = new BearerAuthVerifier('my-key');
    expect(await v.verify('')).toBe(false);
  });

  it('EC-4: returns false for different-length token (no RangeError)', async () => {
    const v = new BearerAuthVerifier('short');
    expect(await v.verify('this-is-a-much-longer-token-than-expected')).toBe(false);
  });

  it('fail-closed: empty-string key rejects everything', async () => {
    const fc = new BearerAuthVerifier('');
    expect(await fc.verify('')).toBe(false);
    expect(await fc.verify('anything')).toBe(false);
    expect(await fc.verify('secret')).toBe(false);
  });
});

describe('BearerAuthVerifier.resolvePrincipal (legacy key → default-workspace owner)', () => {
  it('resolves the valid legacy key to the seeded default owner with RAG_DATA_SCOPES (F-test-2 + M10)', async () => {
    const v = new BearerAuthVerifier('my-key');
    await expect(v.resolvePrincipal('my-key')).resolves.toEqual({
      workspaceId: 'default',
      userId: 'default-owner',
      role: 'owner',
      scopes: ['rag:read', 'rag:write', 'rag:delete'],
    });
  });

  it('M10 (ADR D3): the legacy key gets data scopes but NO admin scope on the scope axis', async () => {
    const v = new BearerAuthVerifier('my-key');
    const p = await v.resolvePrincipal('my-key');
    expect(p?.scopes).not.toContain('rag:admin');
    expect(p?.scopes).not.toContain('rag:platform-admin');
  });

  it('resolves a wrong key to null (→ 401 upstream)', async () => {
    const v = new BearerAuthVerifier('my-key');
    await expect(v.resolvePrincipal('wrong')).resolves.toBeNull();
  });

  it('fail-closed key resolves everything to null', async () => {
    const fc = new BearerAuthVerifier('');
    await expect(fc.resolvePrincipal('my-key')).resolves.toBeNull();
  });
});
