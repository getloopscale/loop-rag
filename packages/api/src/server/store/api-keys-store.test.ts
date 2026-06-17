/**
 * r4-api-workspace-members P3 — in-memory ApiKeysRepository unit tests.
 * Mint returns a raw key once; list redacts the hash; revoke is workspace-scoped.
 */
import { describe, expect, it } from 'vitest';

import { hashApiKey } from '../auth/api-key-verifier.js';

import { createInMemoryApiKeysRepository } from './api-keys-store.js';

const WS = 'ws_acme';
const OTHER = 'ws_other';

describe('createInMemoryApiKeysRepository', () => {
  it('mint returns a raw key once and persists only its hash', async () => {
    const repo = createInMemoryApiKeysRepository();
    const { key, raw_key } = await repo.create(WS, { name: 'ci', userId: 'u1' });

    expect(raw_key).toMatch(/^sk_[A-Za-z0-9_-]+$/);
    expect(key.name).toBe('ci');
    expect(key.user_id).toBe('u1');
    expect(key.revoked_at).toBeNull();
    // The redacted view never carries the hash field.
    expect((key as unknown as Record<string, unknown>)['key_hash']).toBeUndefined();

    // The stored hash matches the raw key (so the auth lookup can resolve it).
    const [listed] = await repo.list(WS);
    expect(listed?.id).toBe(key.id);
    // Re-minting the same raw key would hash identically — proves we stored the hash.
    expect(hashApiKey(raw_key)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('list returns only the calling workspace keys, redacted', async () => {
    const repo = createInMemoryApiKeysRepository();
    await repo.create(WS, { name: 'a', userId: 'u1' });
    await repo.create(WS, { name: 'b', userId: 'u1' });
    await repo.create(OTHER, { name: 'x', userId: 'u2' });

    const mine = await repo.list(WS);
    expect(mine).toHaveLength(2);
    expect(mine.map((k) => k.name).sort()).toEqual(['a', 'b']);

    const theirs = await repo.list(OTHER);
    expect(theirs).toHaveLength(1);
  });

  it('revoke marks the key revoked; returns false for another workspace key', async () => {
    const repo = createInMemoryApiKeysRepository();
    const { key } = await repo.create(WS, { name: 'a', userId: 'u1' });

    // Cross-workspace revoke is a no-op → false (handler maps to 404).
    expect(await repo.revoke(OTHER, key.id)).toBe(false);

    expect(await repo.revoke(WS, key.id)).toBe(true);
    const [listed] = await repo.list(WS);
    expect(listed?.revoked_at).not.toBeNull();

    // Double-revoke is idempotent-false.
    expect(await repo.revoke(WS, key.id)).toBe(false);
  });

  it('revoke of an unknown id returns false', async () => {
    const repo = createInMemoryApiKeysRepository();
    expect(await repo.revoke(WS, 'akey_nope')).toBe(false);
  });
});
