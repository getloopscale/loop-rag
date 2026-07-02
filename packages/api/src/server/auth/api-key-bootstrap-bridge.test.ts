/**
 * M12 T3.1 — resolveAuthVerifier bootstrap bridge. A fake pool answers the
 * api_keys lookup (miss) + the admin_bootstrap SELECT, so the bridge resolves the
 * bootstrap token to a synthetic platform-admin Principal ONLY while allowed.
 */
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import { BOOTSTRAP_SUBJECT, resolveAuthVerifier } from './api-key-pg-verifier.js';

const BOOTSTRAP = 'boot-secret-token';

/** Fake pool: api_keys lookups miss; admin_bootstrap SELECT returns `consumed`. */
function fakePool(consumed: boolean): Pool {
  const query = (sql: string | { text?: string }): Promise<{ rows: Record<string, unknown>[] }> => {
    const text = typeof sql === 'string' ? sql : (sql.text ?? '');
    if (text.includes('admin_bootstrap')) return Promise.resolve({ rows: [{ consumed }] });
    return Promise.resolve({ rows: [] }); // api_keys / workspace_users lookup miss
  };
  return { query } as unknown as Pool;
}

describe('bootstrap bridge in resolveAuthVerifier (M12)', () => {
  const env = { LOOPKNOWLEDGE_ADMIN_BOOTSTRAP_TOKEN: BOOTSTRAP };

  it('resolves a platform-admin Principal for the bootstrap token when not consumed', async () => {
    const v = resolveAuthVerifier(fakePool(false), env)!;
    const p = await v.resolvePrincipal(BOOTSTRAP);
    expect(p?.userId).toBe(BOOTSTRAP_SUBJECT);
    expect(p?.scopes).toEqual(['rag:platform-admin']);
    expect(p?.role).toBe('member');
  });

  it('resolves null once consumed (bootstrap closed → 401 upstream)', async () => {
    const v = resolveAuthVerifier(fakePool(true), env)!;
    await expect(v.resolvePrincipal(BOOTSTRAP)).resolves.toBeNull();
  });

  it('a non-bootstrap token still misses (null) — the bridge does not fire', async () => {
    const v = resolveAuthVerifier(fakePool(false), env)!;
    await expect(v.resolvePrincipal('some-other-token')).resolves.toBeNull();
  });

  it('bootstrap disabled when the env token is unset', async () => {
    const v = resolveAuthVerifier(fakePool(false), {})!;
    await expect(v.resolvePrincipal(BOOTSTRAP)).resolves.toBeNull();
  });
});
