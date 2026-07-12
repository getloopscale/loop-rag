import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { CommunityStoreError, createCommunityStore, type CommunityInput } from './community-store.js';

type PoolLike = Pick<Pool, 'connect' | 'query'>;

const scope = { workspaceId: 'ws1', collectionId: 'col1' };

const ONE: CommunityInput = {
  communityKey: '0:0',
  level: 0,
  parentKey: null,
  memberEntityIds: ['e1', 'e2'],
  sourceChunkIds: ['ch1'],
  size: 2,
};

/** A fake Pool whose `connect()` yields a client recording every query. */
function fakePool(onQuery?: (sql: string) => void) {
  const calls: { sql: string; params: unknown[] | undefined }[] = [];
  const released: { count: number } = { count: 0 };
  const client = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      onQuery?.(sql);
      return { rows: [], rowCount: 0 };
    }),
    release: vi.fn(() => {
      released.count += 1;
    }),
  };
  const pool = {
    connect: vi.fn(async () => client),
    query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
  } as unknown as PoolLike;
  return { pool, calls, released, client };
}

describe('createCommunityStore', () => {
  it('replace_communities_runs_in_a_transaction_and_returns_count', async () => {
    const { pool, calls, released } = fakePool();
    const n = await createCommunityStore(pool).replaceCommunities(scope, [ONE]);
    expect(n).toBe(1);
    const verbs = calls.map((c) => c.sql.trim().split(/\s+/)[0]);
    expect(verbs[0]).toBe('BEGIN');
    expect(verbs.at(-1)).toBe('COMMIT');
    expect(calls.some((c) => c.sql.includes('pg_advisory_xact_lock'))).toBe(true);
    expect(calls.some((c) => c.sql.startsWith('DELETE FROM graph_communities'))).toBe(true);
    expect(calls.some((c) => c.sql.includes('INSERT INTO graph_communities'))).toBe(true);
    expect(calls.some((c) => c.sql.includes('INSERT INTO graph_community_members'))).toBe(true);
    expect(released.count).toBe(1); // client always released
  });

  it('replace_is_scoped_by_workspace_and_collection', async () => {
    const { pool, calls } = fakePool();
    await createCommunityStore(pool).replaceCommunities(scope, [ONE]);
    const del = calls.find((c) => c.sql.startsWith('DELETE FROM graph_communities'))!;
    expect(del.params).toEqual(['ws1', 'col1']);
    const ins = calls.find((c) => c.sql.includes('INSERT INTO graph_communities'))!;
    // VALUES row params: [id, workspace_id, collection_id, key, level, parent, size, chunks]
    expect(ins.params?.[1]).toBe('ws1');
    expect(ins.params?.[2]).toBe('col1');
  });

  it('empty_communities_deletes_scope_and_inserts_none', async () => {
    const { pool, calls } = fakePool();
    const n = await createCommunityStore(pool).replaceCommunities(scope, []);
    expect(n).toBe(0);
    expect(calls.some((c) => c.sql.startsWith('DELETE FROM graph_communities'))).toBe(true);
    expect(calls.some((c) => c.sql.includes('INSERT INTO graph_communities'))).toBe(false);
  });

  it('db_failure_raises_typed_error_and_rolls_back_and_releases', async () => {
    const { pool, calls, released } = fakePool((sql) => {
      if (sql.startsWith('DELETE')) throw new Error('boom');
    });
    await expect(createCommunityStore(pool).replaceCommunities(scope, [ONE])).rejects.toBeInstanceOf(
      CommunityStoreError,
    );
    expect(calls.some((c) => c.sql.trim().startsWith('ROLLBACK'))).toBe(true);
    expect(released.count).toBe(1); // released even on failure
  });
});
