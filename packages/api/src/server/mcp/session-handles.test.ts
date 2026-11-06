import { describe, expect, it } from 'vitest';

import type { Principal } from '../auth/auth-verifier.js';

import { SessionHandleRegistry } from './session-handles.js';

const PRINCIPAL: Principal = { workspaceId: 'tenant-a', userId: null, role: 'member', scopes: ['rag:read'] };

describe('SessionHandleRegistry', () => {
  it('resolves an issued handle to the principal it was issued for', async () => {
    const registry = new SessionHandleRegistry();
    const handle = registry.issue(PRINCIPAL);
    await expect(registry.resolvePrincipal(handle)).resolves.toEqual(PRINCIPAL);
    await expect(registry.verify(handle)).resolves.toBe(true);
  });

  it('resolves nothing for a handle it never issued', async () => {
    const registry = new SessionHandleRegistry();
    await expect(registry.resolvePrincipal('rag_live_someone_elses_key')).resolves.toBeNull();
    await expect(registry.verify('mcp_session_forged')).resolves.toBe(false);
  });

  it('stops resolving a handle once it is revoked', async () => {
    const registry = new SessionHandleRegistry();
    const handle = registry.issue(PRINCIPAL);
    registry.revoke(handle);
    await expect(registry.resolvePrincipal(handle)).resolves.toBeNull();
    expect(registry.size()).toBe(0);
  });

  it('issues a distinct, unguessable handle per session', () => {
    const registry = new SessionHandleRegistry();
    const a = registry.issue(PRINCIPAL);
    const b = registry.issue(PRINCIPAL);
    expect(a).not.toBe(b);
    // 32 random bytes, base64url: 43 characters after the prefix.
    expect(a).toMatch(/^mcp_session_[A-Za-z0-9_-]{43}$/);
  });

  it('does not let a revoked handle take another session down', async () => {
    const registry = new SessionHandleRegistry();
    const a = registry.issue(PRINCIPAL);
    const b = registry.issue({ ...PRINCIPAL, workspaceId: 'tenant-b' });
    registry.revoke(a);
    await expect(registry.resolvePrincipal(b)).resolves.toMatchObject({ workspaceId: 'tenant-b' });
  });
});
